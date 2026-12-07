import { Box, Text } from "ink";
import type { ReactElement } from "react";
import type { PullRequestSummary } from "../github";
import { theme } from "../theme";
import { PR_STATE_COLOR, PrIcon, prIconState } from "./github-icons";
import { ageOf } from "./issue-row";
import type { DocLine } from "./markdown-lines";
import type { DocSection } from "./scroll-pane";
import { sectionsDoc, slot, titleRows } from "./scroll-pane";

const CHECKS: Record<PullRequestSummary["checks"], { glyph: string; color: string; label: string }> = {
  pass: { glyph: "✓", color: theme.inReview, label: "checks pass" },
  fail: { glyph: "✗", color: theme.urgent, label: "checks fail" },
  pending: { glyph: "◌", color: theme.inProgress, label: "checks running" },
  none: { glyph: " ", color: theme.quaternary, label: "no checks" },
};

const REVIEW: Record<string, { text: string; color: string }> = {
  APPROVED: { text: "approved", color: theme.inReview },
  CHANGES_REQUESTED: { text: "changes", color: theme.urgent },
  REVIEW_REQUIRED: { text: "review", color: theme.secondary },
};

const reviewOf = (pr: PullRequestSummary): { text: string; color: string } =>
  REVIEW[pr.reviewDecision] ?? { text: "-", color: theme.quaternary };

const StateText = ({ pr }: { pr: PullRequestSummary }): ReactElement => {
  const state = prIconState(pr);
  return (
    <Text color={PR_STATE_COLOR[state]}>
      <PrIcon state={state} /> {state}
    </Text>
  );
};

/** Merged PRs age from their merge, open ones from their last update. */
const ageAt = (pr: PullRequestSummary): string => (pr.state === "MERGED" && pr.mergedAt ? pr.mergedAt : pr.updatedAt);

type PrRowProps = {
  pr: PullRequestSummary;
  active: boolean;
  now: number;
  wide: boolean;
  /** The AI review's verdict cell (src/pr-review), if any. */
  verdict?: ReactElement;
};

export const PrRow = ({ pr, active, now, wide, verdict }: PrRowProps): ReactElement => {
  const check = CHECKS[pr.checks];
  const review = reviewOf(pr);
  return (
    <Box backgroundColor={active ? theme.rowSelected : undefined} paddingX={1} gap={1}>
      <Box width={1} flexShrink={0}>
        <Text color={theme.accentBright}>{active ? "▍" : " "}</Text>
      </Box>
      <Box width={5} flexShrink={0}>
        <Text color={theme.tertiary}>#{pr.number}</Text>
      </Box>
      <Box width={8} flexShrink={0}>
        <StateText pr={pr} />
      </Box>
      <Box width={1} flexShrink={0}>
        <Text color={check.color}>{check.glyph}</Text>
      </Box>
      <Box flexGrow={1} flexShrink={1} minWidth={10}>
        <Text color={active ? theme.text : theme.todo} wrap="truncate-end">
          {pr.title}
        </Text>
      </Box>
      {wide && (
        <Box width={14} flexShrink={0}>
          <Text color={theme.secondary} wrap="truncate-end">
            {pr.author.login}
          </Text>
        </Box>
      )}
      {wide && (
        <Box width={14} flexShrink={0} justifyContent="flex-end">
          <Text>
            <Text color={theme.inReview}>+{pr.additions}</Text>
            <Text color={theme.urgent}> −{pr.deletions}</Text>
          </Text>
        </Box>
      )}
      <Box width={8} flexShrink={0}>
        <Text color={review.color}>{review.text}</Text>
      </Box>
      <Box width={14} flexShrink={0}>
        {verdict ?? <Text color={theme.quaternary}>-</Text>}
      </Box>
      <Box width={4} flexShrink={0} justifyContent="flex-end">
        <Text color={theme.tertiary}>{ageOf(ageAt(pr), now)}</Text>
      </Box>
    </Box>
  );
};

/** Slots under the PR header for its extra rows: AI verdict, the issue, merge progress. */
const PR_EXTRA_ROWS = 3;

/** Fixed rows above the PR pane's doc — one element per row. */
type PrHeaderParams = {
  pr: PullRequestSummary;
  width: number;
  now: number;
  /** Extra last rows (the AI review's verdict, merge progress). */
  extra?: ReactElement[];
};

export const prHeader = ({ pr, width, now, extra }: PrHeaderParams): ReactElement[] => {
  const check = CHECKS[pr.checks];
  const review = reviewOf(pr);
  return [
    <Box gap={1}>
      <Text color={theme.tertiary}>#{pr.number}</Text>
      <StateText pr={pr} />
      <Text color={theme.quaternary}>·</Text>
      <Text color={check.color}>
        {check.glyph.trim() ? `${check.glyph} ` : ""}
        {check.label}
      </Text>
      <Text color={theme.quaternary}>·</Text>
      <Text color={review.color}>{review.text === "-" ? "no review needed" : review.text}</Text>
    </Box>,
    ...titleRows(pr.title, width),
    <Text wrap="truncate-end">
      <Text color={theme.secondary}>{pr.headRefName}</Text>
      <Text color={theme.tertiary}> → {pr.baseRefName}</Text>
    </Text>,
    <Box gap={2}>
      <Text color={theme.secondary}>@{pr.author.login}</Text>
      <Text>
        <Text color={theme.inReview}>+{pr.additions}</Text>
        <Text color={theme.urgent}> −{pr.deletions}</Text>
      </Text>
      <Text color={theme.tertiary}>
        {pr.state === "MERGED" ? "merged" : "updated"} {ageOf(ageAt(pr), now)} ago
      </Text>
    </Box>,
    // Fixed slots for the extra rows (verdict, issue, merge), present or not.
    ...Array.from({ length: PR_EXTRA_ROWS }, (_, i) => slot(extra?.[i])),
  ];
};

/** The PR pane's doc: extra sections first (the AI review), then the description. */
export const buildPrDoc = (pr: PullRequestSummary, width: number, before: DocSection[] = []): DocLine[] =>
  sectionsDoc([...before, { title: "Description", markdown: pr.body, empty: "No description." }], width);
