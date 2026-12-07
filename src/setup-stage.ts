import { existsSync, readFileSync, writeFileSync } from "node:fs";

/**
 * What a fixer is doing before Claude starts: `worktree`, `copy files`,
 * `setup: <cmd>`. The engine writes the first one, the launch script the
 * rest, and the script removes the file right before Claude runs, so a
 * present file means "still setting up". One line: `<stage>\t<unix seconds>`.
 */
export type SetupStage = { stage: string; since: number };

export const parseSetupStage = (text: string): SetupStage | null => {
  const [stage, since] = text.trim().split("\t");
  const seconds = Number(since);
  if (!stage || !Number.isFinite(seconds)) return null;
  return { stage, since: seconds * 1000 };
};

export const readSetupStage = (file: string): SetupStage | null =>
  existsSync(file) ? parseSetupStage(readFileSync(file, "utf8")) : null;

export const writeSetupStage = (file: string, stage: string): void =>
  writeFileSync(file, `${stage}\t${Math.floor(Date.now() / 1000)}\n`);

/** `8s`, `1m05s`, `12m`. */
export const elapsedOf = (since: number, now: number): string => {
  const s = Math.max(0, Math.floor((now - since) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 10) return `${m}m${String(s % 60).padStart(2, "0")}s`;
  return `${m}m`;
};

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching terminal escape codes is the point
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

/**
 * The last `lines` lines of a setup log as plain text: colour codes dropped,
 * and a line redrawn with `\r` (a progress bar) reduced to its last drawing.
 */
export const logTail = (text: string, lines: number): string => {
  const all = text
    .replace(ANSI, "")
    .replace(/\s+$/, "")
    .split("\n")
    .map((line) => line.split("\r").filter(Boolean).at(-1) ?? "");
  return all.slice(-lines).join("\n");
};
