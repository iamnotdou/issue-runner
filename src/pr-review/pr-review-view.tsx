import { Text } from "ink";
import type { ReactElement } from "react";
import type { IssueStatus, TrackedIssue } from "../state";
import { theme } from "../theme";
import { IssueIcon } from "../tui/github-icons";
import type { DocSection } from "../tui/scroll-pane";
import type { PrMergeStatus } from "./pr-merge";
import type { PrReviewState, PrVerdictKind } from "./pr-review";

const KIND: Record<PrVerdictKind, { glyph: string; text: string; color: string }> = {
  merge: { glyph: "✓", text: "merge", color: theme.inReview },
  changes: { glyph: "✗", text: "changes", color: theme.urgent },
  blocked: { glyph: "⊘", text: "blocked", color: theme.high },
  wait: { glyph: "◌", text: "wait", color: theme.inProgress },
};

/** Column-sized verdict for the PR list; `outdated` when commits came after the review. */
export const PrVerdictBadge = ({
  state,
  outdated,
}: {
  state: PrReviewState | null;
  outdated: boolean;
}): ReactElement => {
  if (!state) return <Text color={theme.quaternary}>-</Text>;
  if (state.phase === "running") return <Text color={theme.inProgress}>● reviewing</Text>;
  if (state.phase === "ended" || !state.kind) return <Text color={theme.tertiary}>○ no verdict</Text>;
  const k = KIND[state.kind];
  return (
    <Text color={outdated ? theme.tertiary : k.color}>
      {k.glyph} {outdated ? `${k.text}, old` : k.text}
    </Text>
  );
};

/** The pane's review row: the verdict line in full. */
export const PrVerdictLine = ({ state, outdated }: { state: PrReviewState; outdated: boolean }): ReactElement => (
  <Text wrap="truncate-end">
    <Text color={theme.tertiary}>AI review </Text>
    {state.phase === "running" ? (
      <Text color={theme.inProgress}>● running — enter jumps in</Text>
    ) : state.verdict && state.kind ? (
      <Text color={outdated ? theme.tertiary : KIND[state.kind].color}>{state.verdict}</Text>
    ) : (
      <Text color={theme.tertiary}>ended without a verdict — enter starts it again</Text>
    )}
    {outdated && <Text color={theme.high}> · new commits since — enter reviews again</Text>}
  </Text>
);

export const prReviewSections = (state: PrReviewState | null): DocSection[] =>
  state
    ? [{ title: "AI review", markdown: state.report, empty: "Reviewing — the report appears here when it is done." }]
    : [];

/** The list cell: merge progress when there is any, else the AI verdict. */
export const PrStatusCell = ({
  state,
  outdated,
  merge,
  autoMerge,
  merged,
  issueStatus,
}: {
  state: PrReviewState | null;
  outdated: boolean;
  merge: PrMergeStatus | null;
  autoMerge: boolean;
  merged: boolean;
  /** Status of the issue-runner issue behind the PR, when there is one. */
  issueStatus: IssueStatus | null;
}): ReactElement => {
  // The state column already says merged: show what the AI review had said.
  if (merged) return <PrVerdictBadge state={state} outdated={false} />;
  if (issueStatus === "fixing") return <Text color={theme.inProgress}>◐ fixing</Text>;
  if (issueStatus === "verifying") return <Text color={theme.inReview}>◕ verifying</Text>;
  if (autoMerge) return <Text color={theme.inProgress}>◌ auto-merge</Text>;
  if (merge?.state === "merging") return <Text color={theme.inProgress}>◌ merging</Text>;
  if (merge?.state === "merged") return <Text color={theme.accentBright}>✓ merged</Text>;
  if (merge?.state === "failed" && (!state || merge.at > (state.startedAt ?? ""))) {
    return <Text color={theme.urgent}>✗ not merged</Text>;
  }
  return <PrVerdictBadge state={state} outdated={outdated} />;
};

/** The pane's merge row, when a merge was tried or auto-merge is on. */
export const PrMergeLine = ({
  merge,
  autoMerge,
}: {
  merge: PrMergeStatus | null;
  autoMerge: boolean;
}): ReactElement | null => {
  if (!merge && !autoMerge) return null;
  const color =
    merge?.state === "failed" ? theme.urgent : merge?.state === "merged" ? theme.accentBright : theme.inProgress;
  return (
    <Text wrap="truncate-end">
      <Text color={theme.tertiary}>merge </Text>
      <Text color={autoMerge ? theme.inProgress : color}>
        {autoMerge ? "auto-merge on: GitHub merges it when checks pass" : merge?.message}
      </Text>
    </Text>
  );
};

const ISSUE_STEP: Partial<Record<IssueStatus, string>> = {
  fixing: "being fixed — the verifier checks it next",
  verifying: "the verifier is checking the fix",
  verified: "fix verified",
  failed: "the verifier failed it after every round",
  blocked: "the fixer is stuck",
  fixed: "fixer done, nothing to verify",
};

/** The pane's row for PRs made by issue-runner: where the issue's work is, and what to push. */
export const PrIssueLine = ({ issue, unpushed }: { issue: TrackedIssue; unpushed: number | null }): ReactElement => (
  <Text wrap="truncate-end">
    <IssueIcon />
    <Text color={theme.tertiary}> issue #{issue.number} </Text>
    <Text
      color={
        issue.status === "verified"
          ? theme.inReview
          : issue.status === "fixing" || issue.status === "verifying"
            ? theme.inProgress
            : theme.secondary
      }
    >
      {ISSUE_STEP[issue.status] ?? issue.status}
    </Text>
    <Text color={theme.quaternary}> · I goes there</Text>
    {unpushed !== null && unpushed > 0 && (
      <Text color={theme.accentBright}>
        {" "}
        · {unpushed} new commit{unpushed === 1 ? "" : "s"} not on the PR — p pushes
      </Text>
    )}
  </Text>
);
