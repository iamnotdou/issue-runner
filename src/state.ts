import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { logStateChanges } from "./events";
import type { RepoContext } from "./repo";

export const ISSUE_STATUSES = ["queued", "fixing", "fixed", "verifying", "verified", "failed", "blocked"] as const;

export type IssueStatus = (typeof ISSUE_STATUSES)[number];

export type PrChecks = "pass" | "fail" | "pending" | "none";

export type PrInfo = {
  number: number;
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  isDraft: boolean;
  checks: PrChecks;
};

/**
 * Why an issue stopped on a failure. A parked issue is left alone by the
 * automation until you release it or act on it yourself (src/park.ts).
 */
export type ParkCode = "rounds" | "no-verdict" | "session-lost" | "setup" | "fixer-blocked" | "cost" | "pr-rounds";

export type Parked = {
  code: ParkCode;
  at: string;
  /** The step that was running when it stopped, for the ones that stop mid-step. */
  was?: "fixing" | "verifying";
};

/** One Claude session that worked on the issue; its transcript says what it used (src/usage.ts). */
export type SessionRecord = { id: string; role: "fixer" | "verifier"; round: number; startedAt: string };

export type TrackedIssue = {
  number: number;
  title: string;
  url: string;
  status: IssueStatus;
  branch: string;
  worktree: string;
  /** Skill the fixer session was started with (`fix`, `investigate`, or a skill name). */
  skill: string | null;
  /** Set while the issue waits for a free session slot; the scheduler starts it. */
  pendingSkill: string | null;
  fixerSessionId: string | null;
  verifierSessionId: string | null;
  /** Last verifier verdict for the current round. */
  verdict: "pass" | "fail" | null;
  pr: PrInfo | null;
  /** Fix → verify rounds so far. */
  round: number;
  note: string | null;
  /** Set when the issue stopped on a failure; cleared by any change of status. */
  parked: Parked | null;
  /** Every session started for the issue, oldest first. */
  sessions: SessionRecord[];
  /** Estimated dollars this issue may use before it parks; null means config `maxCost`. Raised by releasing it. */
  budget: number | null;
  /** Times the automation sent the issue's PR back by itself since you last did, or it merged. */
  prRounds: number;
  /** The PR head the automation last sent back for: it is not sent back for the same commit twice. */
  sentBackFor: string | null;
  /** Settled issues are hidden from the Sessions list but kept here with their files. */
  settledAt: string | null;
  /** Brought back by hand after its PR merged: the automation leaves it unsettled. */
  keepAfterMerge: boolean;
  updatedAt: string;
};

export type RunnerState = {
  repo: string;
  root: string;
  issues: Record<string, TrackedIssue>;
};

const DEFAULTS: Omit<TrackedIssue, "number" | "title" | "url" | "branch" | "worktree" | "updatedAt"> = {
  status: "queued",
  skill: null,
  pendingSkill: null,
  fixerSessionId: null,
  verifierSessionId: null,
  verdict: null,
  pr: null,
  round: 0,
  note: null,
  parked: null,
  sessions: [],
  budget: null,
  prRounds: 0,
  sentBackFor: null,
  settledAt: null,
  keepAfterMerge: false,
};

export const readState = (repo: RepoContext): RunnerState => {
  if (!existsSync(repo.stateFile)) return { repo: repo.slug, root: repo.root, issues: {} };
  const raw = JSON.parse(readFileSync(repo.stateFile, "utf8")) as RunnerState;
  // Older state files lack newer fields: fill them with defaults.
  for (const [key, issue] of Object.entries(raw.issues)) {
    raw.issues[key] = { ...DEFAULTS, ...issue };
  }
  return raw;
};

export const writeState = (repo: RepoContext, state: RunnerState): void => {
  // Every change to an issue is logged for the Activity tab (src/events.ts).
  const before = existsSync(repo.stateFile) ? readState(repo) : null;
  mkdirSync(dirname(repo.stateFile), { recursive: true });
  const tmp = `${repo.stateFile}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ ...state, root: repo.root }, null, 2)}\n`);
  renameSync(tmp, repo.stateFile);
  logStateChanges(repo, before, state);
};

export type TrackIssueParams = { number: number; title: string };

/** Tracks issues as `queued`; already-tracked ones are left as they are. Returns the newly tracked. */
export const trackIssues = (repo: RepoContext, issues: TrackIssueParams[]): number[] => {
  const state = readState(repo);
  const added: number[] = [];
  for (const { number, title } of issues) {
    if (state.issues[String(number)]) continue;
    state.issues[String(number)] = {
      ...DEFAULTS,
      number,
      title,
      url: `https://github.com/${repo.slug}/issues/${number}`,
      branch: `fix/issue-${number}`,
      worktree: join(repo.worktreesDir, `issue-${number}`),
      updatedAt: new Date().toISOString(),
    };
    added.push(number);
  }
  writeState(repo, state);
  return added;
};

/** Per-issue files: prompts, launchers, status/verdict/reports written by the sessions. */
export const issueDir = (repo: RepoContext, number: number): string => join(repo.home, "issues", String(number));

export const getIssue = (repo: RepoContext, number: number): TrackedIssue => {
  const issue = readState(repo).issues[String(number)];
  if (!issue) throw new Error(`issue #${number} is not tracked`);
  return issue;
};

export const updateIssue = (
  repo: RepoContext,
  number: number,
  patch: Partial<Omit<TrackedIssue, "number">>,
): TrackedIssue => {
  const state = readState(repo);
  const current = state.issues[String(number)];
  if (!current) throw new Error(`issue #${number} is not tracked — run "issues add ${number}" first`);
  const next: TrackedIssue = { ...current, ...patch, updatedAt: new Date().toISOString() };
  // Parked belongs to the status it was set with: moving on (or parking again) replaces it.
  if (patch.status !== undefined && !("parked" in patch)) next.parked = null;
  state.issues[String(number)] = next;
  writeState(repo, state);
  return next;
};

export const removeIssue = (repo: RepoContext, number: number): void => {
  const state = readState(repo);
  delete state.issues[String(number)];
  writeState(repo, state);
};
