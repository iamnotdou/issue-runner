// The activity log behind the Activity tab: one JSON line per thing that
// happened to your issues and PRs, appended to <home>/events.jsonl.
//
// Most events come from one place: every state.json write is compared with
// the state it replaces (`logStateChanges`), so a status, round, PR, checks or
// settle change is logged without each caller having to remember. The few
// things that never touch state.json (AI PR reviews, merges, pushes, blind
// reviews) call `logEvent` themselves. History from before the log existed is
// rebuilt once from the files on disk and marked approximate.

import { appendFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { notify } from "./notify";
import type { RepoContext } from "./repo";
import type { RunnerState, TrackedIssue } from "./state";

export const EVENT_KINDS = [
  "tracked",
  "waiting",
  "fixer-started",
  "fixer-done",
  "blocked",
  "verify-started",
  "verified",
  "verify-failed",
  "failed",
  "sent-back",
  "pr-opened",
  "pr-ready",
  "pr-pushed",
  "checks-failed",
  "checks-passed",
  "review-started",
  "review-verdict",
  "review-cancelled",
  "blind-review",
  "approved",
  "auto-merge",
  "merged",
  "merge-failed",
  "pr-closed",
  "settled",
  "unsettled",
  "discarded",
  "recovered",
  "released",
  "plan-approved",
  "plan-rejected",
  "find-started",
  "find-finished",
  "draft-opened",
  "draft-rejected",
  "problem",
] as const;

export type EventKind = (typeof EVENT_KINDS)[number];

export type ActivityEvent = {
  /** Unique and stable across re-reads and trims; ordered by time for events written since ids exist. */
  id: string;
  /** ISO time. */
  at: string;
  kind: EventKind;
  issue?: number;
  pr?: number;
  /** The short detail after the kind's label ("round 2", the verifier's reason, a verdict). */
  text: string;
  /** Rebuilt from file times, not seen happening. */
  approx?: boolean;
};

/** An event before it is written: logEvent gives it its time and id. */
export type NewEvent = Omit<ActivityEvent, "at" | "id">;

/** Events that are problems: the "problems" filter and the red tab count. */
export const PROBLEM_KINDS: ReadonlySet<EventKind> = new Set([
  "blocked",
  "verify-failed",
  "failed",
  "checks-failed",
  "merge-failed",
  "problem",
]);

const MAX_EVENTS = 10_000;

const eventsFile = (repo: RepoContext): string => join(repo.home, "events.jsonl");
const seenFile = (repo: RepoContext): string => join(repo.home, "activity-seen");

/** A new event's id: its time in ms (base 36, fixed width, so ids sort by time) and a random suffix. */
export const newEventId = (at: string): string =>
  `${Date.parse(at).toString(36).padStart(9, "0")}-${crypto.randomUUID().slice(0, 8)}`;

/** Lines written before ids existed get one from their content: the same line always gets the same id. */
const legacyEventId = (line: string): string => `legacy-${Bun.hash(line).toString(36)}`;

export const logEvent = (repo: RepoContext, event: NewEvent & { at?: string }): void => {
  try {
    ensureBackfilled(repo);
    const at = event.at ?? new Date().toISOString();
    appendFileSync(eventsFile(repo), `${JSON.stringify({ ...event, at, id: newEventId(at) })}\n`);
    notify(repo, event);
  } catch {
    // The log is a view, never a reason for real work to fail.
  }
};

// ── From state changes ──────────────────────────────────────────────────────

const statusEvent = (before: TrackedIssue, after: TrackedIssue): NewEvent | null => {
  const issue = after.number;
  const note = after.note ?? "";
  switch (after.status) {
    case "queued":
      return after.pendingSkill ? { kind: "waiting", issue, text: `waiting for a slot · ${after.pendingSkill}` } : null;
    case "fixing":
      if (after.verdict === "fail" && after.round > before.round) {
        return {
          kind: "verify-failed",
          issue,
          text: `round ${before.round} → back to the fixer${note ? ` · ${note.replace(/^round \d+:\s*/, "")}` : ""}`,
        };
      }
      if (note.startsWith("PR #")) return { kind: "sent-back", issue, text: note };
      return {
        kind: "fixer-started",
        issue,
        text: `${before.status === "queued" || before.fixerSessionId !== after.fixerSessionId ? "started" : "resumed"} · ${after.skill ?? "fix"}`,
      };
    case "fixed":
      return { kind: "fixer-done", issue, text: note || "done" };
    case "verifying":
      return { kind: "verify-started", issue, text: `round ${Math.max(1, after.round)}` };
    case "verified":
      return { kind: "verified", issue, text: after.round > 1 ? `after ${after.round} rounds` : "first round" };
    case "failed":
      return { kind: "failed", issue, text: `after every round${note ? ` · ${note}` : ""}` };
    case "blocked":
      return { kind: "blocked", issue, text: note || "the fixer is stuck" };
  }
};

/** What changed between two snapshots of one issue, as events. */
export const issueChanges = (before: TrackedIssue | undefined, after: TrackedIssue | undefined): NewEvent[] => {
  if (!before && after) return [{ kind: "tracked", issue: after.number, text: after.title }];
  if (before && !after) return [{ kind: "discarded", issue: before.number, text: before.title }];
  if (!before || !after) return [];
  const out: NewEvent[] = [];
  const issue = after.number;
  const statusChanged =
    before.status !== after.status ||
    before.round !== after.round ||
    (after.status === "queued" && !before.pendingSkill && !!after.pendingSkill) ||
    (after.status === "fixing" && before.fixerSessionId !== after.fixerSessionId);
  if (statusChanged) {
    const e = statusEvent(before, after);
    if (e) out.push(e);
  } else if (after.note && after.note !== before.note && !after.note.startsWith("round ")) {
    out.push({ kind: "problem", issue, text: after.note });
  }
  const a = before.pr;
  const b = after.pr;
  if (b && (!a || a.number !== b.number)) {
    out.push({ kind: "pr-opened", issue, pr: b.number, text: b.isDraft ? "draft" : "ready for review" });
  } else if (a && b) {
    if (a.isDraft && !b.isDraft && b.state === "OPEN")
      out.push({ kind: "pr-ready", issue, pr: b.number, text: "marked ready" });
    if (a.state !== "MERGED" && b.state === "MERGED") out.push({ kind: "merged", issue, pr: b.number, text: "merged" });
    if (a.state === "OPEN" && b.state === "CLOSED")
      out.push({ kind: "pr-closed", issue, pr: b.number, text: "closed without merging" });
    if (b.state === "OPEN" && a.checks !== b.checks) {
      if (b.checks === "fail") out.push({ kind: "checks-failed", issue, pr: b.number, text: "a check fails" });
      if (b.checks === "pass" && (a.checks === "fail" || a.checks === "pending")) {
        out.push({ kind: "checks-passed", issue, pr: b.number, text: "all checks pass" });
      }
    }
  }
  if (!before.settledAt && after.settledAt) out.push({ kind: "settled", issue, text: "hidden from Sessions" });
  if (before.settledAt && !after.settledAt && after.status === before.status) {
    out.push({ kind: "unsettled", issue, text: "back on Sessions" });
  }
  return out;
};

/** Logs every change between the state on disk and the state about to replace it. */
export const logStateChanges = (repo: RepoContext, before: RunnerState | null, after: RunnerState): void => {
  if (!before) return;
  const numbers = new Set([...Object.keys(before.issues), ...Object.keys(after.issues)]);
  for (const n of numbers) {
    for (const e of issueChanges(before.issues[n], after.issues[n])) logEvent(repo, e);
  }
};

// ── Reading ─────────────────────────────────────────────────────────────────

/** Kinds that happen once per PR/issue: a second copy (logged two ways) is dropped. */
const ONCE: ReadonlySet<EventKind> = new Set(["merged", "pr-opened", "discarded", "pr-closed"]);

const parseLines = (text: string): ActivityEvent[] =>
  text
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        const e = JSON.parse(line) as Omit<ActivityEvent, "id"> & { id?: unknown };
        if (typeof e.at !== "string" || !EVENT_KINDS.includes(e.kind)) return [];
        return [{ ...e, id: typeof e.id === "string" && e.id ? e.id : legacyEventId(line) }];
      } catch {
        return [];
      }
    });

/** Every event, newest first. */
export const readEvents = (repo: RepoContext): ActivityEvent[] => {
  ensureBackfilled(repo);
  const file = eventsFile(repo);
  if (!existsSync(file)) return [];
  const events = parseLines(readFileSync(file, "utf8"));
  if (events.length > MAX_EVENTS * 1.2) {
    // Keep the file from growing for ever: the newest MAX_EVENTS stay.
    const kept = events.slice(-MAX_EVENTS);
    writeFileSync(
      file,
      kept
        .map((e) => JSON.stringify(e))
        .join("\n")
        .concat("\n"),
    );
  }
  const seen = new Set<string>();
  const out: ActivityEvent[] = [];
  for (const e of [...events].sort((x, y) => Date.parse(x.at) - Date.parse(y.at))) {
    if (ONCE.has(e.kind)) {
      const key = `${e.kind}:${e.pr ?? ""}:${e.kind === "discarded" ? e.at : ""}:${e.pr ? "" : e.issue}`;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(e);
  }
  return out.reverse();
};

/** `--since` as an ISO time: an ISO date, or a span back from now (`90s`, `15m`, `2h`, `3d`). Null when unreadable. */
export const parseSince = (since: string, now: number = Date.now()): string | null => {
  const span = /^(\d+)\s*([smhd])$/.exec(since.trim());
  if (span) {
    const unit = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }[span[2] as "s" | "m" | "h" | "d"];
    return new Date(now - Number(span[1]) * unit).toISOString();
  }
  const t = Date.parse(since);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

/**
 * The events after the one with id `after` (oldest first in, oldest first out): a reader that stopped
 * resumes exactly where it was. Throws when that event is no longer in the log (trimmed, or a wrong id).
 */
export const eventsAfter = (oldestFirst: ActivityEvent[], after: string): ActivityEvent[] => {
  const i = oldestFirst.findIndex((e) => e.id === after);
  if (i < 0) throw new Error(`no event with id ${after} in the log (it may have been trimmed) — use since instead`);
  return oldestFirst.slice(i + 1);
};

/** When you last looked at the Activity tab (ISO), or null. */
export const readSeen = (repo: RepoContext): string | null => {
  const f = seenFile(repo);
  return existsSync(f) ? readFileSync(f, "utf8").trim() || null : null;
};

export const writeSeen = (repo: RepoContext, at: string = new Date().toISOString()): void => {
  try {
    writeFileSync(seenFile(repo), `${at}\n`);
  } catch {
    // ignore
  }
};

// ── Backfill: the past, rebuilt once from file times ────────────────────────

const mtime = (file: string): string | null => (existsSync(file) ? statSync(file).mtime.toISOString() : null);

const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
};

/** Approximate events for everything that happened before events.jsonl existed. */
export const backfillEvents = (repo: RepoContext): ActivityEvent[] => {
  const out: ActivityEvent[] = [];
  const push = (at: string | null, e: Omit<ActivityEvent, "id" | "at" | "approx">): void => {
    if (at) out.push({ id: newEventId(at), at, ...e, approx: true });
  };
  const state = readJson<RunnerState>(repo.stateFile);
  for (const t of Object.values(state?.issues ?? {})) {
    const dir = join(repo.home, "issues", String(t.number));
    push(mtime(join(dir, "prompt.md")), {
      kind: "fixer-started",
      issue: t.number,
      text: `started · ${t.skill ?? "fix"}`,
    });
    const verdict = existsSync(join(dir, "verdict")) ? readFileSync(join(dir, "verdict"), "utf8").trim() : "";
    const verdictAt = mtime(join(dir, "verdict"));
    if (/^PASS/i.test(verdict))
      push(verdictAt, {
        kind: "verified",
        issue: t.number,
        text: t.round > 1 ? `after ${t.round} rounds` : "first round",
      });
    else if (/^FAIL/i.test(verdict)) {
      push(verdictAt, {
        kind: t.status === "failed" ? "failed" : "verify-failed",
        issue: t.number,
        text: verdict.replace(/^FAIL:?\s*/i, ""),
      });
    }
    if (t.status === "blocked")
      push(t.updatedAt, { kind: "blocked", issue: t.number, text: t.note ?? "the fixer is stuck" });
    if (t.pr)
      push(mtime(join(dir, "pr-body.md")) ?? verdictAt ?? t.updatedAt, {
        kind: "pr-opened",
        issue: t.number,
        pr: t.pr.number,
        text: t.pr.isDraft ? "draft" : "ready for review",
      });
    if (t.settledAt) push(t.settledAt, { kind: "settled", issue: t.number, text: "hidden from Sessions" });
  }
  const reviews = join(repo.home, "pr-reviews");
  for (const n of existsSync(reviews) ? readdirSync(reviews) : []) {
    const pr = Number(n);
    if (!Number.isInteger(pr)) continue;
    const record = readJson<{ startedAt: string }>(join(reviews, n, "record.json"));
    push(record?.startedAt ?? null, { kind: "review-started", pr, text: "pr-review skill" });
    const v = existsSync(join(reviews, n, "verdict"))
      ? readFileSync(join(reviews, n, "verdict"), "utf8")
          .trim()
          .split("\n")[0]
      : "";
    if (v) push(mtime(join(reviews, n, "verdict")), { kind: "review-verdict", pr, text: v });
  }
  const merges = join(repo.home, "pr-merges");
  for (const name of existsSync(merges) ? readdirSync(merges) : []) {
    const pr = Number(name.replace(/\.json$/, ""));
    const m = readJson<{ state: string; message: string; at: string }>(join(merges, name));
    if (!m || !Number.isInteger(pr)) continue;
    const kind: EventKind =
      m.state === "merged"
        ? "merged"
        : m.state === "auto"
          ? "auto-merge"
          : m.state === "failed"
            ? "merge-failed"
            : "approved";
    push(m.at, { kind, pr, text: m.message });
  }
  const discarded = join(repo.home, "archive", "discarded");
  for (const name of existsSync(discarded) ? readdirSync(discarded) : []) {
    const [n, ms] = name.split("-");
    const record = readJson<TrackedIssue>(join(discarded, name, "record.json"));
    if (n && ms)
      push(new Date(Number(ms)).toISOString(), { kind: "discarded", issue: Number(n), text: record?.title ?? "" });
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
};

let backfilled = false;

/** Writes the rebuilt past once, the first time the log is touched. */
const ensureBackfilled = (repo: RepoContext): void => {
  if (backfilled) return;
  backfilled = true;
  const file = eventsFile(repo);
  if (existsSync(file)) return;
  const past = backfillEvents(repo);
  writeFileSync(
    file,
    past
      .map((e) => JSON.stringify(e))
      .join("\n")
      .concat(past.length ? "\n" : ""),
  );
};
