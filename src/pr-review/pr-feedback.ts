// `f` on the PRs tab: send a PR's problems back to the issue's fixer session —
// the AI review's findings, conflicts with the base, failing CI, a refused
// merge. The fixer fixes and commits; the verifier runs as usual; `p` pushes
// the new commits to the same PR.
import { writeFileSync } from "node:fs";
import type { PullRequestSummary } from "../github";
import { issueFiles, sendPrFeedbackToFixer } from "../launch";
import type { RepoContext } from "../repo";
import { enforce, sendBackBlocker } from "../rules";
import type { TrackedIssue } from "../state";
import { readState } from "../state";
import type { PrMergeStatus } from "./pr-merge";
import { readMergeStatus } from "./pr-merge";
import type { PrReviewState } from "./pr-review";
import { prReviewReportFile, prReviewState } from "./pr-review";

/** The issue-runner issue whose branch this PR is (null for PRs made elsewhere). */
export const trackedIssueForPr = (repo: RepoContext, pr: PullRequestSummary): TrackedIssue | null =>
  Object.values(readState(repo).issues).find((i) => i.branch === pr.headRefName) ?? null;

export type FeedbackReason = "review" | "conflicts" | "ci" | "merge";

export type FeedbackInputs = {
  pr: PullRequestSummary;
  review: PrReviewState | null;
  merge: PrMergeStatus | null;
  reviewFile: string | null;
};

/** Everything `feedbackReasons` and `sendPrBack` read about a PR, from its files. */
export const feedbackInputs = (repo: RepoContext, pr: PullRequestSummary): FeedbackInputs => {
  const review = prReviewState(repo, pr.number);
  return {
    pr,
    review,
    merge: readMergeStatus(repo, pr.number),
    reviewFile: review ? prReviewReportFile(repo, pr.number) : null,
  };
};

/** What is wrong with the PR that its fixer can fix. Empty when nothing is. */
export const feedbackReasons = ({ pr, review, merge }: FeedbackInputs): FeedbackReason[] => {
  const reasons: FeedbackReason[] = [];
  const reviewCurrent = review && review.headSha === pr.headRefOid;
  if (reviewCurrent && review.phase === "done" && (review.kind === "changes" || review.kind === "blocked")) {
    reasons.push("review");
  }
  if (pr.mergeable === "CONFLICTING") reasons.push("conflicts");
  if (pr.checks === "fail") reasons.push("ci");
  if (merge?.state === "failed" && !reasons.includes("conflicts")) reasons.push("merge");
  return reasons;
};

const LABEL: Record<FeedbackReason, string> = {
  review: "AI review",
  conflicts: "conflicts",
  ci: "failing CI",
  merge: "merge refused",
};

export const describeReasons = (reasons: FeedbackReason[]): string => reasons.map((r) => LABEL[r]).join(", ");

const buildFeedback = ({ pr, review, merge, reviewFile }: FeedbackInputs, reasons: FeedbackReason[]): string => {
  const parts = [
    `# PR #${pr.number} needs more work before it can merge`,
    "",
    `Your work on this branch is open as pull request #${pr.number} (${pr.url}) into \`${pr.baseRefName}\`. It cannot merge yet. Fix what is below in this worktree.`,
  ];
  if (reasons.includes("review")) {
    parts.push(
      "",
      "## AI review",
      `A review of the PR came back \`${review?.verdict ?? ""}\`. The full report is at ${reviewFile}: read it. Fix every blocker and major finding. Minor ones and nits only when they are cheap and in scope. If you disagree with a finding, leave the code and explain why in your report.`,
    );
  }
  if (reasons.includes("conflicts")) {
    parts.push(
      "",
      `## Conflicts with \`${pr.baseRefName}\``,
      `The branch no longer merges cleanly. Run \`git fetch origin ${pr.baseRefName}\` and \`git merge origin/${pr.baseRefName}\` (merge, do not rebase: the branch is already pushed). Resolve every conflict keeping both sides' intent, run the checks again, and commit the merge.`,
    );
  }
  if (reasons.includes("ci")) {
    parts.push(
      "",
      "## Failing CI",
      `Some checks fail on the PR. Read them with \`gh pr checks ${pr.number}\` and \`gh run view <run-id> --log-failed | tail -n 200\` (reading is fine; do not re-run or change anything on GitHub). Fix the failures this branch causes. A failure that also happens on \`${pr.baseRefName}\` without your change is not yours: say so in the report and leave it.`,
    );
  }
  if (reasons.includes("merge") && merge) {
    parts.push(
      "",
      "## Merge refused",
      `Merging was refused with: ${merge.message}. Fix it if the cause is in the branch; otherwise say so in the report.`,
    );
  }
  parts.push(
    "",
    "## When you are done",
    "Commit on this branch, then update the report at $ISSUE_RUNNER_REPORT (what you changed for each point above) and write `DONE` to $ISSUE_RUNNER_STATUS, as before. A verifier checks it again. Do not push and do not comment on GitHub: the user pushes to the PR.",
  );
  return `${parts.join("\n")}\n`;
};

/** Writes the feedback for the issue's fixer and sends it. Returns what was sent back. */
export const sendPrBack = async (
  repo: RepoContext,
  issue: TrackedIssue,
  inputs: FeedbackInputs,
): Promise<FeedbackReason[]> => {
  const reasons = feedbackReasons(inputs);
  enforce(sendBackBlocker(inputs.pr, issue, reasons));
  const f = issueFiles(repo, issue.number);
  writeFileSync(f.prFeedback, buildFeedback(inputs, reasons));
  await sendPrFeedbackToFixer(
    repo,
    issue.number,
    `Your pull request #${inputs.pr.number} needs more work (${describeReasons(reasons)}). Read ${f.prFeedback} and do what it says.`,
    `PR #${inputs.pr.number} sent back: ${describeReasons(reasons)}`,
  );
  return reasons;
};
