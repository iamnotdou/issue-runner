// GitHub profile photos in the terminal, through the Kitty graphics protocol's
// Unicode placeholders (Ghostty, kitty, WezTerm). Each photo is uploaded to
// the terminal once; it is then drawn by printing placeholder characters whose
// colour names the image. They are plain text to Ink and tmux, so the photos
// scroll, move and clear with the list. Two sizes: 2×1 cells (list rows) and
// 4×2 (the pane). Anywhere else, or before a photo arrives, coloured initials.
//
// Photos come from github.com/<login>.png, cached in <home>/avatars as PNG
// (GitHub sends JPEG; the protocol takes PNG, so macOS `sips` converts).
// ISSUE_RUNNER_AVATARS=off turns photos off, =on forces them.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { useEffect, useState } from "react";
import { RUNNER_HOME } from "../repo";

export type AvatarSize = "row" | "pane";

export const AVATAR_CELLS: Record<AvatarSize, { cols: number; rows: number }> = {
  row: { cols: 2, rows: 1 },
  pane: { cols: 4, rows: 2 },
};

const ESC = "\x1b";

/** Inside tmux an escape sequence reaches the terminal only wrapped, with its ESCs doubled. */
export const tmuxWrap = (seq: string): string => `${ESC}Ptmux;${seq.replaceAll(ESC, ESC + ESC)}${ESC}\\`;

/** The kitty commands that upload `pngBase64` as image `id` with a virtual placement of cols×rows cells. */
export const uploadCommands = (id: number, pngBase64: string, cols: number, rows: number): string[] => {
  const chunks = pngBase64.match(/.{1,4096}/g) ?? [];
  return chunks.map((chunk, i) => {
    const more = i < chunks.length - 1 ? 1 : 0;
    const head = i === 0 ? `a=T,U=1,f=100,t=d,i=${id},c=${cols},r=${rows},q=2,m=${more}` : `m=${more}`;
    return `${ESC}_G${head};${chunk}${ESC}\\`;
  });
};

const DIACRITICS = [0x0305, 0x030d, 0x030e, 0x0310];

/** One row of an image's placeholder cells; the caller colours it `ansi256(<image id>)`. */
export const placeholderRow = (row: number, cols: number): string =>
  Array.from({ length: cols }, (_, col) =>
    String.fromCodePoint(0x10eeee, DIACRITICS[row] as number, DIACRITICS[col] as number),
  ).join("");

const INITIAL_COLORS = ["#5E6AD2", "#26B5CE", "#4CB782", "#F2994A", "#EB5757", "#BB87FC", "#F7C8C1", "#95A2B3"];

/** Two letters and a colour that stay the same for a login. */
export const initialsOf = (login: string): { text: string; color: string } => {
  const letters = login.replace(/[^A-Za-z0-9]/g, "");
  const text = (letters.slice(0, 2) || "??").toUpperCase().padEnd(2, " ");
  let hash = 0;
  for (const ch of login) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return { text, color: INITIAL_COLORS[hash % INITIAL_COLORS.length] as string };
};

// ── Terminal support ───────────────────────────────────────────────────────

const inTmux = !!process.env.TMUX;

const tmuxOut = (args: string[]): string => {
  const r = Bun.spawnSync(["tmux", ...args], { stdout: "pipe", stderr: "ignore" });
  return r.exitCode === 0 ? r.stdout.toString().trim() : "";
};

let supported: boolean | null = null;

/** Whether this terminal draws images: Ghostty, kitty or WezTerm (inside tmux: the attached client's). */
export const avatarsSupported = (): boolean => {
  if (supported !== null) return supported;
  const setting = process.env.ISSUE_RUNNER_AVATARS;
  if (setting === "off") supported = false;
  else if (setting === "on") supported = true;
  else {
    const names = [process.env.TERM_PROGRAM, process.env.TERM, process.env.KITTY_WINDOW_ID ? "kitty" : ""];
    if (inTmux) names.push(tmuxOut(["display-message", "-p", "#{client_termname}"]));
    supported = names.some((n) => /ghostty|kitty|wezterm/i.test(n ?? ""));
  }
  // tmux drops image escapes unless passthrough is on; only for this pane.
  if (supported && inTmux) {
    Bun.spawnSync([
      "tmux",
      "set",
      "-p",
      ...(process.env.TMUX_PANE ? ["-t", process.env.TMUX_PANE] : []),
      "allow-passthrough",
      "on",
    ]);
  }
  return supported;
};

// ── Store: one photo per login, uploaded once ─────────────────────────────

type Entry = { state: "loading" | "ready" | "failed"; ids?: Record<AvatarSize, number>; png?: string };

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let nextId = 1;

const dir = join(RUNNER_HOME, "avatars");

const send = (seq: string): void => {
  process.stdout.write(inTmux ? tmuxWrap(seq) : seq);
};

const upload = (entry: Entry): void => {
  if (!entry.ids || !entry.png) return;
  for (const size of ["row", "pane"] as const) {
    const { cols, rows } = AVATAR_CELLS[size];
    for (const seq of uploadCommands(entry.ids[size], entry.png, cols, rows)) send(seq);
  }
};

const fetchPng = async (login: string): Promise<string> => {
  mkdirSync(dir, { recursive: true });
  const png = join(dir, `${login}.png`);
  if (!existsSync(png)) {
    const res = await fetch(`https://github.com/${encodeURIComponent(login)}.png?size=64`);
    if (!res.ok) throw new Error(`avatar ${login}: ${res.status}`);
    const raw = join(dir, `${login}.download`);
    await Bun.write(raw, await res.arrayBuffer());
    const sips = Bun.spawn(["sips", "-s", "format", "png", raw, "--out", png], { stdout: "ignore", stderr: "ignore" });
    if ((await sips.exited) !== 0) throw new Error(`avatar ${login}: could not convert`);
  }
  return Buffer.from(await Bun.file(png).arrayBuffer()).toString("base64");
};

const load = (login: string): void => {
  // Image ids are colours 1–255 in the placeholders: two per photo, so up to 127 people.
  if (nextId + 1 > 255) {
    entries.set(login, { state: "failed" });
    return;
  }
  const ids = { row: nextId, pane: nextId + 1 };
  nextId += 2;
  const entry: Entry = { state: "loading", ids };
  entries.set(login, entry);
  fetchPng(login)
    .then((png) => {
      entry.png = png;
      upload(entry);
      entry.state = "ready";
    })
    .catch(() => {
      entry.state = "failed";
    })
    .finally(() => {
      for (const l of listeners) l();
    });
};

/**
 * Photos live in the terminal, not in tmux: a terminal that attaches later
 * (or again) has none. When the attached clients change, upload them again.
 */
let clients = "";
let watching = false;
const watchClients = (): void => {
  if (watching || !inTmux) return;
  watching = true;
  setInterval(() => {
    const now = tmuxOut(["list-clients", "-F", "#{client_pid}"]);
    if (now === clients) return;
    clients = now;
    for (const entry of entries.values()) if (entry.state === "ready") upload(entry);
  }, 3000).unref();
};

/** The image id to draw `login` at `size`, or null while it loads, failed, or the terminal can't. */
export const useAvatar = (login: string | undefined, size: AvatarSize): number | null => {
  const [, setTick] = useState(0);
  const on = !!login && avatarsSupported();
  useEffect(() => {
    const listener = (): void => setTick((t) => t + 1);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  useEffect(() => {
    if (!on || !login || entries.has(login)) return;
    watchClients();
    load(login);
  }, [on, login]);
  if (!on || !login) return null;
  const entry = entries.get(login);
  return entry?.state === "ready" && entry.ids ? entry.ids[size] : null;
};
