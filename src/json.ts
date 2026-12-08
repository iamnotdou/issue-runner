// What `--json` prints: a public, versioned contract for scripts and agents.
// It is built here from the internal records, so state.json can change
// without breaking callers. Adding a field is fine; renaming or removing
// one, or changing what it means, bumps JSON_VERSION.
import type { IssueCost } from "./cost";
import { issueCost } from "./cost";
import type { ActivityEvent, EventKind } from "./events";
import { PROBLEM_KINDS } from "./events";
import type { PullRequestSummary } from "./github";
import { PARK_LABEL } from "./park";
import type { FeedbackReason } from "./pr-review/pr-feedback";
import type { PrReviewState } from "./pr-review/pr-review";
import type { RepoContext } from "./repo";
import type { Refusal } from "./rules";
import { isPlanReady } from "./rules";
import type { IssueStatus, ParkCode, PrChecks, TrackedIssue } from "./state";
import { totalTokens } from "./usage";

export const JSON_VERSION = 1;

export type IssueJson = {
  number: number;
  title: string;
  url: string;
  status: IssueStatus;
  /** Queued and waiting for a free session slot (the scheduler starts it). */
  waiting: boolean;
  /** The skill it runs with, or the one it waits to start with. */
  skill: string | null;
  verdict: "pass" | "fail" | null;
  round: number;
  note: string | null;
  branch: string;
  worktree: string;
  pr: { number: number; url: string; state: "open" | "draft" | "merged" | "closed"; checks: PrChecks } | null;
  settled: boolean;
  /** A finished investigation whose report waits to be approved (a fixer starts with it) or rejected. */
  planReady: boolean;
  /** Set when the issue stopped on a failure: the automation leaves it alone until it is released. */
  parked: { code: ParkCode; label: string; at: string } | null;
  /**
   * What its sessions have used, from their transcripts: estimated dollars at
   * API list prices and tokens of every kind, in total and per session.
   * `unpriced` names models with no known price (their tokens count, their
   * dollars don't). Null when it was not worked out.
   */
  cost: {
    usd: number;
    tokens: number;
    unpriced: string[];
    steps: { role: "fixer" | "verifier"; round: number; usd: number; tokens: number }[];
  } | null;
  /** ISO time of the last change. */
  updatedAt: string;
};

export type IssueListJson = {
  v: typeof JSON_VERSION;
  repo: { slug: string; root: string; base: string };
  issues: IssueJson[];
};

const prState = (pr: NonNullable<TrackedIssue["pr"]>): NonNullable<IssueJson["pr"]>["state"] =>
  pr.state === "OPEN" ? (pr.isDraft ? "draft" : "open") : pr.state === "MERGED" ? "merged" : "closed";

const round2 = (usd: number): number => Math.round(usd * 100) / 100;

export const issueJson = (i: TrackedIssue, cost: IssueCost | null = null): IssueJson => ({
  number: i.number,
  title: i.title,
  url: i.url,
  status: i.status,
  waiting: !!i.pendingSkill && i.status === "queued",
  skill: i.skill ?? i.pendingSkill,
  verdict: i.verdict,
  round: i.round,
  note: i.note,
  branch: i.branch,
  worktree: i.worktree,
  pr: i.pr ? { number: i.pr.number, url: i.pr.url, state: prState(i.pr), checks: i.pr.checks } : null,
  settled: !!i.settledAt,
  planReady: isPlanReady(i),
  parked: i.parked ? { code: i.parked.code, label: PARK_LABEL[i.parked.code], at: i.parked.at } : null,
  cost: cost && {
    usd: round2(cost.total.usd),
    tokens: totalTokens(cost.total.tokens),
    unpriced: cost.total.unpriced,
    steps: cost.steps.map((s) => ({
      role: s.role,
      round: s.round,
      usd: round2(s.cost.usd),
      tokens: totalTokens(s.cost.tokens),
    })),
  },
  updatedAt: i.updatedAt,
});

export const issueListJson = (repo: RepoContext, issues: TrackedIssue[]): IssueListJson => ({
  v: JSON_VERSION,
  repo: { slug: repo.slug, root: repo.root, base: repo.defaultBranch },
  issues: issues.map((i) => issueJson(i, issueCost(repo, i))),
});

export type PrJson = {
  number: number;
  title: string;
  url: string;
  state: "open" | "draft" | "merged" | "closed";
  author: string;
  head: string;
  base: string;
  checks: PrChecks;
  /** MERGEABLE, CONFLICTING, or UNKNOWN while GitHub works it out. */
  mergeable: string;
  /** The issue-runner issue whose branch this is; null for PRs made elsewhere. */
  issue: number | null;
  review: {
    phase: PrReviewState["phase"];
    kind: PrReviewState["kind"];
    verdict: string | null;
    outdated: boolean;
  } | null;
  /** Why `merge` would refuse it now (null: it may merge), from src/rules.ts. */
  mergeBlocked: Refusal<string> | null;
  /** What `send-back` would send its fixer; empty when nothing. */
  sendBack: FeedbackReason[];
};

export type PrListJson = { v: typeof JSON_VERSION; repo: IssueListJson["repo"]; prs: PrJson[] };

type PrJsonInputs = {
  pr: PullRequestSummary;
  issue: number | null;
  review: PrReviewState | null;
  mergeBlocked: Refusal<string> | null;
  sendBack: FeedbackReason[];
};

export const prJson = ({ pr, issue, review, mergeBlocked, sendBack }: PrJsonInputs): PrJson => ({
  number: pr.number,
  title: pr.title,
  url: pr.url,
  state: pr.state === "OPEN" ? (pr.isDraft ? "draft" : "open") : pr.state === "MERGED" ? "merged" : "closed",
  author: pr.author.login,
  head: pr.headRefName,
  base: pr.baseRefName,
  checks: pr.checks,
  mergeable: pr.mergeable,
  issue,
  review: review
    ? { phase: review.phase, kind: review.kind, verdict: review.verdict, outdated: review.headSha !== pr.headRefOid }
    : null,
  mergeBlocked: mergeBlocked ? { code: mergeBlocked.code, reason: mergeBlocked.reason } : null,
  sendBack,
});

export const prListJson = (repo: RepoContext, prs: PrJson[]): PrListJson => ({
  v: JSON_VERSION,
  repo: { slug: repo.slug, root: repo.root, base: repo.defaultBranch },
  prs,
});

/** One line of `issues events --json` (NDJSON: one event per line, oldest first). */
export type EventJson = {
  v: typeof JSON_VERSION;
  /** Unique; pass it back as --after (or MCP `after`) to get only what came after it. */
  id: string;
  repo: string;
  /** ISO time. */
  at: string;
  kind: EventKind;
  issue: number | null;
  pr: number | null;
  text: string;
  /** Something went wrong (blocked, failed round, failing checks, refused merge, …). */
  problem: boolean;
  /** Rebuilt from file times, not seen happening. */
  approx: boolean;
};

export const eventJson = (repo: RepoContext, e: ActivityEvent): EventJson => ({
  v: JSON_VERSION,
  id: e.id,
  repo: repo.slug,
  at: e.at,
  kind: e.kind,
  issue: e.issue ?? null,
  pr: e.pr ?? null,
  text: e.text,
  problem: PROBLEM_KINDS.has(e.kind),
  approx: !!e.approx,
});

/** One thing an action command did (or decided not to do) to one issue or PR. */
export type ActionResultJson = {
  issue: number | null;
  pr: number | null;
  /** What happened, a stable word per command: started, waiting, opened, pushed, merged, auto-merge, sent-back, skipped, … */
  outcome: string;
  /** The line the plain CLI prints. */
  message: string;
  url: string | null;
};

/** What an action command (start, pr, push, merge, …) prints with --json — also when it fails. */
export type ActionReportJson = {
  v: typeof JSON_VERSION;
  command: string;
  ok: boolean;
  /** Everything done before it stopped, in order. */
  results: ActionResultJson[];
  /** Why it stopped: `code` is a rule's refusal code (exit 2), null for a failure (exit 1). */
  error: { code: string | null; reason: string } | null;
};

export const actionResult = (
  r: Partial<ActionResultJson> & Pick<ActionResultJson, "outcome" | "message">,
): ActionResultJson => ({
  issue: r.issue ?? null,
  pr: r.pr ?? null,
  outcome: r.outcome,
  message: r.message,
  url: r.url ?? null,
});

export const actionReport = (
  command: string,
  results: ActionResultJson[],
  error: ActionReportJson["error"] = null,
): ActionReportJson => ({ v: JSON_VERSION, command, ok: !error, results, error });

/** Prints one JSON document on stdout — nothing else goes there in --json mode. */
export const printJson = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
};
