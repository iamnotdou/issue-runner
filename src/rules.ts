// What issue-runner refuses to do, and why. Pure checks, one place: the TUI,
// the CLI and the actions themselves (lifecycle, pr-merge, pr-feedback) all ask
// these, so every front end enforces the same rules. Each returns null when
// the action may go ahead, or a refusal: a stable `code` a front end can map
// to its own hint or tone, and a `reason` worded for any front end.

import type { PullRequestSummary } from "./github";
import { isReadOnlySkill } from "./launch";
import { PARK_LABEL } from "./park";
import type { FeedbackReason } from "./pr-review/pr-feedback";
import type { PrReviewState } from "./pr-review/pr-review";
import type { TrackedIssue } from "./state";

export type Refusal<Code extends string> = { code: Code; reason: string };

/** Thrown by an action whose rule said no. Front ends tell it apart from a failure (the CLI exits 2). */
export class Refused extends Error {
  readonly code: string;
  constructor(refusal: Refusal<string>) {
    super(refusal.reason);
    this.name = "Refused";
    this.code = refusal.code;
  }
}

/** Throws the refusal, if there is one. */
export const enforce = (refusal: Refusal<string> | null): void => {
  if (refusal) throw new Refused(refusal);
};

const notOpenReason = (pr: PullRequestSummary): string => `PR #${pr.number} is already ${pr.state.toLowerCase()}`;

/** A session is working on the issue right now: its branch is about to change. */
export const isBusy = (issue: TrackedIssue): boolean => issue.status === "fixing" || issue.status === "verifying";

/**
 * A merged issue the automation settles by itself: its sessions have nothing
 * left to do. Not while a session works on it, and not once you brought it back.
 */
export const autoSettleDue = (issue: TrackedIssue): boolean =>
  issue.pr?.state === "MERGED" && !issue.settledAt && !issue.keepAfterMerge && !isBusy(issue);

export type CancelReviewRefusalCode = "not-running";

/** Cancel an AI PR review: only one whose session is still going. */
export const cancelReviewBlocker = (
  pr: number,
  review: PrReviewState | null,
): Refusal<CancelReviewRefusalCode> | null =>
  review?.phase === "running" ? null : { code: "not-running", reason: `PR #${pr} has no AI review running` };

/** The AI review is of an older head than the PR's current one. */
export const isReviewOutdated = (pr: PullRequestSummary, review: PrReviewState | null): boolean =>
  !!review && review.headSha !== pr.headRefOid;

export type MergeRefusalCode =
  | "not-open"
  | "draft"
  | "no-review"
  | "review-not-merge"
  | "review-outdated"
  | "auto-merge-on";

/**
 * Merge only what a finished AI review cleared for the PR's current head.
 * Conflicts are checked live, just before merging (`planMerge`).
 */
export const mergeBlocker = (
  pr: PullRequestSummary,
  review: PrReviewState | null,
): Refusal<MergeRefusalCode> | null => {
  if (pr.state !== "OPEN") return { code: "not-open", reason: notOpenReason(pr) };
  if (pr.isDraft) return { code: "draft", reason: "it's a draft" };
  if (review?.phase !== "done") return { code: "no-review", reason: "it has no finished AI review" };
  if (review.kind !== "merge") return { code: "review-not-merge", reason: `the AI review says ${review.verdict}` };
  if (isReviewOutdated(pr, review)) return { code: "review-outdated", reason: "new commits came after the AI review" };
  if (pr.autoMergeRequest) return { code: "auto-merge-on", reason: "auto-merge is already on" };
  return null;
};

export type PushRefusalCode = "no-open-pr" | "nothing-to-push" | "busy";

/** Push new commits to the issue's open PR — not while a session is still changing the branch. */
export const pushBlocker = (issue: TrackedIssue, ahead: number | null): Refusal<PushRefusalCode> | null => {
  if (issue.pr?.state !== "OPEN") return { code: "no-open-pr", reason: `#${issue.number} has no open PR to push to` };
  if (ahead === 0) {
    return {
      code: "nothing-to-push",
      reason: `PR #${issue.pr.number} already has every commit of #${issue.number} — nothing to push`,
    };
  }
  if (isBusy(issue)) {
    return { code: "busy", reason: `#${issue.number} is still ${issue.status} — push once it is verified` };
  }
  return null;
};

export type OpenPrRefusalCode = "merged" | "read-only";

/** Open a PR for the issue's branch. (An open PR is pushed to instead; see `pushBlocker`.) */
export const openPrBlocker = (issue: TrackedIssue): Refusal<OpenPrRefusalCode> | null => {
  if (issue.pr?.state === "MERGED") {
    return { code: "merged", reason: `#${issue.number}'s PR #${issue.pr.number} is merged` };
  }
  if (isReadOnlySkill(issue.skill)) {
    return { code: "read-only", reason: `#${issue.number} was an investigation — nothing to open a PR with` };
  }
  return null;
};

export type SendBackRefusalCode = "not-open" | "not-runner-pr" | "busy" | "nothing-to-send" | "over-budget";

/** Send a PR's problems back to its fixer: only issue-runner's PRs, not while busy, only with something to fix. */
export const sendBackBlocker = (
  pr: PullRequestSummary,
  issue: TrackedIssue | null,
  reasons: FeedbackReason[],
): Refusal<SendBackRefusalCode> | null => {
  if (pr.state !== "OPEN") return { code: "not-open", reason: notOpenReason(pr) };
  if (!issue) {
    return {
      code: "not-runner-pr",
      reason: `PR #${pr.number} wasn't made by issue-runner — there is no fixer session to send it to`,
    };
  }
  if (isBusy(issue)) return { code: "busy", reason: `#${issue.number} is already ${issue.status}` };
  const overBudget = overBudgetBlocker(issue);
  if (overBudget) return overBudget;
  if (reasons.length === 0) {
    return {
      code: "nothing-to-send",
      reason: `Nothing to send back for PR #${pr.number}: no changes asked, no conflicts, CI not failing`,
    };
  }
  return null;
};

export type PrReviewRefusalCode = "not-open" | "no-skill" | "running";

/** Start an AI review of the PR: open PRs only, with the skill installed, one at a time. */
export const prReviewBlocker = (
  pr: PullRequestSummary,
  review: PrReviewState | null,
  skillInstalled: boolean,
): Refusal<PrReviewRefusalCode> | null => {
  if (pr.state !== "OPEN") return { code: "not-open", reason: notOpenReason(pr) };
  if (!skillInstalled) {
    return { code: "no-skill", reason: "the pr-review skill isn't installed (~/.claude/skills/pr-review)" };
  }
  if (review?.phase === "running") return { code: "running", reason: `PR #${pr.number} is being reviewed right now` };
  return null;
};

/**
 * An issue parked over its budget moves only through a release, which is what
 * raises the budget: anything else would start a session the next tick stops.
 */
export const overBudgetBlocker = (issue: TrackedIssue): Refusal<"over-budget"> | null =>
  issue.parked?.code === "cost"
    ? {
        code: "over-budget",
        reason: `#${issue.number} is over its cost budget — release it first (issues release ${issue.number})`,
      }
    : null;

export type MessageRefusalCode = "no-session" | "verifying" | "settled" | "over-budget";

/** Type a message into the issue's fixer (answer a blocked one, ask for more): not while the verifier judges. */
export const messageBlocker = (issue: TrackedIssue): Refusal<MessageRefusalCode> | null => {
  if (!issue.fixerSessionId) {
    return { code: "no-session", reason: `#${issue.number} has no fixer session yet — start it first` };
  }
  if (issue.settledAt) return { code: "settled", reason: `#${issue.number} is settled — unsettle it first` };
  if (issue.status === "verifying") {
    return { code: "verifying", reason: `#${issue.number}'s verifier is judging the work — message after its verdict` };
  }
  return overBudgetBlocker(issue);
};

/**
 * Should the automation push the issue's new commits to its open PR (config
 * `autoPush`)? Only verified work, and never for a parked issue.
 */
export const autoPushDue = (issue: TrackedIssue, ahead: number | null): boolean =>
  issue.status === "verified" && !issue.parked && ahead !== null && ahead > 0 && pushBlocker(issue, ahead) === null;

/**
 * What the automation does about a PR with problems (config `autoSendBack`):
 * "send" them to the fixer, "park" the issue once that was done `maxRounds`
 * times, or null to leave it. It waits while a session works, while commits
 * are not pushed yet (the PR does not show the work), and it never sends back
 * twice for the same PR head (`head`).
 */
export const autoSendBackDecision = (
  issue: TrackedIssue,
  head: string,
  reasons: FeedbackReason[],
  ahead: number | null,
  maxRounds: number,
): "send" | "park" | null => {
  if (!autoSendBackCandidate(issue, ahead)) return null;
  if (reasons.length === 0 || issue.sentBackFor === head) return null;
  return issue.prRounds >= maxRounds ? "park" : "send";
};

/** The part of `autoSendBackDecision` that needs nothing from GitHub: is the PR worth looking at? */
export const autoSendBackCandidate = (issue: TrackedIssue, ahead: number | null): boolean =>
  issue.pr?.state === "OPEN" &&
  !issue.settledAt &&
  !issue.parked &&
  !isBusy(issue) &&
  // Waiting for a slot: the start the user asked for comes first.
  issue.status !== "queued" &&
  !issue.pendingSkill &&
  !isReadOnlySkill(issue.skill) &&
  !!issue.fixerSessionId &&
  ahead === 0;

/** An investigation that finished: its report is a plan waiting for a yes or a no. */
export const isPlanReady = (issue: TrackedIssue): boolean =>
  isReadOnlySkill(issue.skill) && issue.status === "fixed" && !issue.settledAt;

export type PlanRefusalCode = "not-a-plan" | "not-ready" | "settled";

/** Approve or reject a plan: only a finished investigation. */
export const planBlocker = (issue: TrackedIssue): Refusal<PlanRefusalCode> | null => {
  if (issue.settledAt) return { code: "settled", reason: `#${issue.number} is settled — unsettle it first` };
  if (!isReadOnlySkill(issue.skill)) {
    return {
      code: "not-a-plan",
      reason: `#${issue.number} was not started with investigate — there is no plan to decide on`,
    };
  }
  if (issue.status !== "fixed") {
    return { code: "not-ready", reason: `#${issue.number}'s investigation is ${issue.status}, not finished` };
  }
  return null;
};

export type RetryRefusalCode = "parked";

/** May the automation start a session for the issue by itself? Not once it parked: that waits for you. */
export const retryBlocker = (issue: TrackedIssue): Refusal<RetryRefusalCode> | null =>
  issue.parked
    ? { code: "parked", reason: `#${issue.number} is parked (${PARK_LABEL[issue.parked.code]}) — release it first` }
    : null;

export type ReleaseRefusalCode = "not-parked" | "needs-answer" | "settled";

/** Release a parked issue: only a parked one, and not one whose fixer is waiting for an answer. */
export const releaseBlocker = (issue: TrackedIssue): Refusal<ReleaseRefusalCode> | null => {
  if (issue.settledAt) return { code: "settled", reason: `#${issue.number} is settled — unsettle it first` };
  if (!issue.parked) return { code: "not-parked", reason: `#${issue.number} is not parked` };
  if (issue.parked.code === "fixer-blocked") {
    return {
      code: "needs-answer",
      reason: `#${issue.number}'s fixer is waiting for an answer${issue.note ? ` (${issue.note})` : ""} — send it a message`,
    };
  }
  return null;
};

export type ReverifyRefusalCode = "busy" | "over-budget";

/** Run the verifier again: not while a session is still changing or judging the branch. */
export const reverifyBlocker = (issue: TrackedIssue): Refusal<ReverifyRefusalCode> | null =>
  isBusy(issue) ? { code: "busy", reason: `#${issue.number} is still ${issue.status}` } : overBudgetBlocker(issue);

// ── Finder (src/finder) ─────────────────────────────────────────────────────

export type FindRefusalCode = "find-running" | "no-slot" | "too-many-drafts";

type FindInputs = { running: boolean; freeSlot: boolean; pending: number; maxPending: number };

/**
 * Start a find run: one at a time, within the session slots, and not while
 * the user is behind on the drafts earlier runs left (more would only pile up).
 */
export const findBlocker = ({
  running,
  freeSlot,
  pending,
  maxPending,
}: FindInputs): Refusal<FindRefusalCode> | null => {
  if (running) return { code: "find-running", reason: "a find run is already going" };
  if (pending >= maxPending) {
    return {
      code: "too-many-drafts",
      reason: `${pending} drafts are waiting for you (limit ${maxPending}) — open or reject some first`,
    };
  }
  if (!freeSlot) return { code: "no-slot", reason: "every session slot is busy — try again when one is free" };
  return null;
};

/** Cancel a find run: only one that is going. */
export const cancelFindBlocker = (running: boolean): Refusal<"find-not-running"> | null =>
  running ? null : { code: "find-not-running", reason: "no find run is going" };

type DraftLike = {
  id: number;
  status: "pending" | "opened" | "rejected";
  private: boolean;
  issue: { number: number } | null;
};

export type DraftRefusalCode = "draft-opened" | "draft-rejected";

/** Open or reject a draft: only one still waiting for the user. */
export const decideDraftBlocker = (draft: DraftLike): Refusal<DraftRefusalCode> | null => {
  if (draft.status === "opened") {
    return { code: "draft-opened", reason: `draft ${draft.id} was already opened as #${draft.issue?.number ?? "?"}` };
  }
  if (draft.status === "rejected") return { code: "draft-rejected", reason: `draft ${draft.id} was rejected` };
  return null;
};

export type OpenDraftRefusalCode = DraftRefusalCode | "draft-private" | "draft-unreadable";

type OpenDraftInputs = { allowPublic: boolean; repoPrivate: boolean; readable: boolean };

/**
 * Open a draft as an issue. A security finding on a public repo would be a
 * disclosure, so it needs the user to say so. A draft whose file lost its
 * `# title` line or its body has nothing to open.
 */
export const openDraftBlocker = (
  draft: DraftLike,
  { allowPublic, repoPrivate, readable }: OpenDraftInputs,
): Refusal<OpenDraftRefusalCode> | null => {
  const decided = decideDraftBlocker(draft);
  if (decided) return decided;
  if (!readable) {
    return {
      code: "draft-unreadable",
      reason: `draft ${draft.id} needs a \`# title\` first line and a body below it`,
    };
  }
  if (draft.private && !repoPrivate && !allowPublic) {
    return {
      code: "draft-private",
      reason: `draft ${draft.id} is a security finding and this repo is public — report it as a private security advisory, or pass --public to open it as an issue anyway`,
    };
  }
  return null;
};

export type ScheduledFindRefusalCode = FindRefusalCode | "not-due" | "issues-waiting";

type ScheduledFindInputs = FindInputs & {
  everyHours: number;
  now: number;
  /** When the last run started and when the last scheduled start failed (ms); null for never. */
  lastStartedAt: number | null;
  lastFailedAt: number | null;
  /** An issue is waiting for a session slot. */
  waiting: boolean;
};

/**
 * A run the automation starts by itself (config `finder.every`): only when
 * the last run, or the last failed try, is at least that old, and never
 * ahead of an issue that waits for the slot.
 */
export const scheduledFindBlocker = (i: ScheduledFindInputs): Refusal<ScheduledFindRefusalCode> | null => {
  const last = Math.max(i.lastStartedAt ?? 0, i.lastFailedAt ?? 0);
  if (last > 0 && i.now - last < i.everyHours * 3_600_000)
    return { code: "not-due", reason: "the last run is too recent" };
  if (i.waiting) return { code: "issues-waiting", reason: "an issue is waiting for a session slot" };
  return findBlocker(i);
};
