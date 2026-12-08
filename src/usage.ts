// What a session used, read from its Claude Code transcript
// (<claude config>/projects/<cwd>/<session id>.jsonl): tokens per model, and
// what they would cost at API list prices. The cost is an estimate: on a
// subscription nothing is billed per token, and a price that changed since
// this table was written is wrong until `prices` in config.json corrects it.
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Tokens = {
  input: number;
  output: number;
  cacheRead: number;
  /** Cache writes kept five minutes / one hour: they are priced differently. */
  cacheWrite5m: number;
  cacheWrite1h: number;
};

export type SessionUsage = { byModel: Record<string, Tokens> };

/** Dollars per million tokens. Cache prices default from `input` when left out. */
export type ModelPrice = {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite5m?: number;
  cacheWrite1h?: number;
};

/** API list prices on 2026-11-03, by model id prefix (the longest match wins). */
export const DEFAULT_PRICES: Record<string, ModelPrice> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-mythos-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-fable-5": { input: 10, output: 50 },
  "claude-mythos-5": { input: 10, output: 50 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25 },
  "claude-opus-4": { input: 5, output: 25 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10 },
  "claude-sonnet-4": { input: 3, output: 15 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-haiku-4": { input: 1, output: 5 },
};

export const ZERO: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };

export const addTokens = (a: Tokens, b: Tokens): Tokens => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite5m: a.cacheWrite5m + b.cacheWrite5m,
  cacheWrite1h: a.cacheWrite1h + b.cacheWrite1h,
});

export const totalTokens = (t: Tokens): number => t.input + t.output + t.cacheRead + t.cacheWrite5m + t.cacheWrite1h;

type UsageLine = {
  type?: string;
  message?: {
    id?: string;
    model?: string;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
    };
  };
};

type Counted = { model: string; tokens: Tokens };

/** Lines read so far from one transcript: usage per message id, and the unfinished last line. */
type Reading = { perMessage: Map<string, Counted>; anonymous: number; rest: string };

const newReading = (): Reading => ({ perMessage: new Map(), anonymous: 0, rest: "" });

/**
 * Adds more of a transcript to a reading. One API response is written as
 * several lines (one per content block), each repeating its usage: a message
 * id is counted once, with the last usage seen for it. The text after the
 * last newline is kept for the next call: it may be a line still being written.
 */
const readMore = (reading: Reading, text: string): void => {
  const lines = (reading.rest + text).split("\n");
  reading.rest = lines.pop() ?? "";
  for (const raw of lines) {
    if (!raw.includes('"usage"')) continue;
    let line: UsageLine;
    try {
      line = JSON.parse(raw) as UsageLine;
    } catch {
      continue;
    }
    const u = line.type === "assistant" ? line.message?.usage : undefined;
    if (!u) continue;
    const written = u.cache_creation_input_tokens ?? 0;
    const hour = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    reading.perMessage.set(line.message?.id ?? `line-${reading.anonymous++}`, {
      model: line.message?.model ?? "unknown",
      tokens: {
        input: u.input_tokens ?? 0,
        output: u.output_tokens ?? 0,
        cacheRead: u.cache_read_input_tokens ?? 0,
        cacheWrite5m: u.cache_creation?.ephemeral_5m_input_tokens ?? Math.max(0, written - hour),
        cacheWrite1h: hour,
      },
    });
  }
};

const usageOf = (reading: Reading): SessionUsage => {
  const byModel: Record<string, Tokens> = {};
  for (const { model, tokens } of reading.perMessage.values()) {
    byModel[model] = addTokens(byModel[model] ?? ZERO, tokens);
  }
  return { byModel };
};

/** Sums a whole transcript. */
export const parseTranscript = (text: string): SessionUsage => {
  const reading = newReading();
  readMore(reading, text.endsWith("\n") ? text : `${text}\n`);
  return usageOf(reading);
};

export const priceFor = (model: string, prices: Record<string, ModelPrice>): ModelPrice | null => {
  const key = Object.keys(prices)
    .filter((k) => model.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  return key ? (prices[key] ?? null) : null;
};

export type Cost = {
  /** Estimated dollars at list prices; models without a price are left out. */
  usd: number;
  tokens: Tokens;
  /** Models used that have no price: `usd` is too low by what they used. */
  unpriced: string[];
};

export const costOf = (usage: SessionUsage, overrides: Record<string, ModelPrice> = {}): Cost => {
  const prices = { ...DEFAULT_PRICES, ...overrides };
  let usd = 0;
  let tokens = ZERO;
  const unpriced: string[] = [];
  for (const [model, t] of Object.entries(usage.byModel)) {
    tokens = addTokens(tokens, t);
    const p = priceFor(model, prices);
    if (!p) {
      if (totalTokens(t) > 0) unpriced.push(model);
      continue;
    }
    usd +=
      (t.input * p.input +
        t.output * p.output +
        t.cacheRead * (p.cacheRead ?? p.input * 0.1) +
        t.cacheWrite5m * (p.cacheWrite5m ?? p.input * 1.25) +
        t.cacheWrite1h * (p.cacheWrite1h ?? p.input * 2)) /
      1_000_000;
  }
  return { usd, tokens, unpriced };
};

export const addCosts = (costs: Cost[]): Cost => ({
  usd: costs.reduce((s, c) => s + c.usd, 0),
  tokens: costs.reduce((t, c) => addTokens(t, c.tokens), ZERO),
  unpriced: [...new Set(costs.flatMap((c) => c.unpriced))],
});

/** Where Claude Code keeps transcripts; $ISSUE_RUNNER_TRANSCRIPTS points tests and other setups elsewhere. */
export const transcriptsDir = (): string =>
  process.env.ISSUE_RUNNER_TRANSCRIPTS ?? join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects");

const located = new Map<string, string>();
/** Sessions with no transcript when last looked for: not searched again for a while. */
const missing = new Map<string, number>();
const LOOK_AGAIN_AFTER_MS = 15_000;

/** The transcript of a session, whichever project folder it is in; null when there is none (yet). */
export const findTranscript = (
  sessionId: string,
  dir: string = transcriptsDir(),
  now: number = Date.now(),
): string | null => {
  const key = `${dir}/${sessionId}`;
  const known = located.get(key);
  if (known && existsSync(known)) return known;
  if (now - (missing.get(key) ?? Number.NEGATIVE_INFINITY) < LOOK_AGAIN_AFTER_MS) return null;
  let folders: string[] = [];
  try {
    folders = readdirSync(dir);
  } catch {
    // no transcripts folder at all
  }
  for (const folder of folders) {
    const file = join(dir, folder, `${sessionId}.jsonl`);
    if (existsSync(file)) {
      located.set(key, file);
      missing.delete(key);
      return file;
    }
  }
  missing.set(key, now);
  return null;
};

const readings = new Map<string, { size: number; reading: Reading; usage: SessionUsage }>();

/**
 * A session's usage so far. A transcript only grows, so only what was added
 * since the last call is read: cheap enough to call while drawing, however
 * long the session has run.
 */
export const sessionUsage = (sessionId: string, dir?: string): SessionUsage | null => {
  const file = findTranscript(sessionId, dir);
  if (!file) return null;
  try {
    const { size } = statSync(file);
    let entry = readings.get(file);
    if (entry && entry.size === size) return entry.usage;
    // Smaller than before: not the file that was being read. Start over.
    if (!entry || size < entry.size) entry = { size: 0, reading: newReading(), usage: { byModel: {} } };
    const added = Buffer.alloc(size - entry.size);
    const fd = openSync(file, "r");
    try {
      readSync(fd, added, 0, added.length, entry.size);
    } finally {
      closeSync(fd);
    }
    readMore(entry.reading, added.toString("utf8"));
    entry.size = size;
    entry.usage = usageOf(entry.reading);
    readings.set(file, entry);
    return entry.usage;
  } catch {
    return null;
  }
};

/** `1.2k`, `3.4M`: token counts short enough for a row. */
export const shortTokens = (n: number): string =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(1)}M`
    : n >= 1_000
      ? `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}k`
      : String(n);

export const shortUsd = (usd: number): string => (usd >= 100 ? `$${usd.toFixed(0)}` : `$${usd.toFixed(2)}`);
