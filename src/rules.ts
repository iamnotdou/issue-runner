// What issue-runner refuses to do, and why. Pure checks, one place: the TUI,
// the CLI and the actions themselves (lifecycle, pr-merge, pr-feedback) all ask
// these, so every front end enforces the same rules. Each returns null when
// the action may go ahead, or a refusal: a stable `code` a front end can map
// to its own hint or tone, and a `reason` worded for any front end.

import type { PullRequestSummary } from "./github";
import { isReadOnlySkill } from "./launch";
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

export type SendBackRefusalCode = "not-open" | "not-runner-pr" | "busy" | "nothing-to-send";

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

export type MessageRefusalCode = "no-session" | "verifying" | "settled";

/** Type a message into the issue's fixer (answer a blocked one, ask for more): not while the verifier judges. */
export const messageBlocker = (issue: TrackedIssue): Refusal<MessageRefusalCode> | null => {
  if (!issue.fixerSessionId) {
    return { code: "no-session", reason: `#${issue.number} has no fixer session yet — start it first` };
  }
  if (issue.settledAt) return { code: "settled", reason: `#${issue.number} is settled — unsettle it first` };
  if (issue.status === "verifying") {
    return { code: "verifying", reason: `#${issue.number}'s verifier is judging the work — message after its verdict` };
  }
  return null;
};

export type ReverifyRefusalCode = "busy";

/** Run the verifier again: not while a session is still changing or judging the branch. */
export const reverifyBlocker = (issue: TrackedIssue): Refusal<ReverifyRefusalCode> | null =>
  isBusy(issue) ? { code: "busy", reason: `#${issue.number} is still ${issue.status}` } : null;
