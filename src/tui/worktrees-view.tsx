// The Worktrees tab (6): every git worktree of the repo, read-only. A row says
// what the worktree is for (an issue's fixer, an AI review, the main
// checkout), its uncommitted changes and how far it is from the base; the
// pane lists the changes.
import { Box, Text } from "ink";
import type { ReactElement } from "react";
import type { TrackedIssue } from "../state";
import { theme } from "../theme";
import type { WorktreeSummary } from "../worktrees";
import { PR_STATE_COLOR } from "./github-icons";
import { ageOf, StatusBadge } from "./issue-row";
import type { DocLine } from "./markdown-lines";
import { fitLines, paneInnerWidth, sectionsDoc, slot } from "./scroll-pane";

const COLS = { owner: 20, changes: 11, base: 12, age: 4 };

export const WorktreesHeaderRow = ({ base }: { base: string }): ReactElement => (
  <Box paddingX={1} gap={1}>
    <Box width={1} flexShrink={0} />
    <Box flexGrow={1} minWidth={10}>
      <Text color={theme.quaternary}>WORKTREE</Text>
    </Box>
    <Box width={COLS.owner} flexShrink={0}>
      <Text color={theme.quaternary}>FOR</Text>
    </Box>
    <Box width={COLS.changes} flexShrink={0}>
      <Text color={theme.quaternary}>CHANGES</Text>
    </Box>
    <Box width={COLS.base} flexShrink={0}>
      <Text color={theme.quaternary} wrap="truncate-end">
        VS {base.toUpperCase()}
      </Text>
    </Box>
    <Box width={COLS.age} flexShrink={0} justifyContent="flex-end">
      <Text color={theme.quaternary}>AGE</Text>
    </Box>
  </Box>
);

/** What the worktree is for, with the issue's status when issue-runner tracks it. */
const OwnerText = ({ w, issue }: { w: WorktreeSummary; issue: TrackedIssue | null }): ReactElement => {
  switch (w.owner.kind) {
    case "main":
      return <Text color={theme.accentBright}>main checkout</Text>;
    case "issue":
      return (
        <Text wrap="truncate-end">
          <Text color={theme.tertiary}>#{w.owner.number} </Text>
          {issue ? (
            <StatusBadge status={issue.status} note={issue.note} />
          ) : (
            <Text color={theme.quaternary}>not tracked</Text>
          )}
        </Text>
      );
    case "pr-review":
      return <Text color={theme.accentBright}>AI review PR #{w.owner.number}</Text>;
    case "blind-review":
      return <Text color={theme.accent}>blind review</Text>;
    case "finder":
      return <Text color={theme.accent}>find run</Text>;
    case "baseline":
      return <Text color={theme.tertiary}>checks on the base</Text>;
    case "other":
      return <Text color={theme.quaternary}>not issue-runner's</Text>;
  }
};

const ChangesCell = ({ w }: { w: WorktreeSummary }): ReactElement =>
  w.missing ? (
    <Text color={theme.urgent}>missing</Text>
  ) : w.changes.length === 0 ? (
    <Text color={theme.tertiary}>clean</Text>
  ) : (
    <Text color={theme.inProgress} wrap="truncate-end">
      {w.changes.length} changed
    </Text>
  );

const BaseCell = ({ w }: { w: WorktreeSummary }): ReactElement => {
  if (w.ahead === null || w.behind === null) return <Text color={theme.quaternary}>-</Text>;
  if (w.ahead === 0 && w.behind === 0) return <Text color={theme.tertiary}>= same</Text>;
  if (w.ahead === 0) return <Text color={PR_STATE_COLOR.merged}>merged</Text>;
  return (
    <Text>
      <Text color={theme.inReview}>↑{w.ahead}</Text>
      <Text color={w.behind > 100 ? theme.high : theme.tertiary}> ↓{w.behind}</Text>
    </Text>
  );
};

type WorktreeRowProps = { w: WorktreeSummary; issue: TrackedIssue | null; active: boolean; now: number };

export const WorktreeRow = ({ w, issue, active, now }: WorktreeRowProps): ReactElement => (
  <Box backgroundColor={active ? theme.rowSelected : undefined} paddingX={1} gap={1}>
    <Box width={1} flexShrink={0}>
      <Text color={theme.accentBright}>{active ? "▍" : w.owner.kind === "main" ? "●" : " "}</Text>
    </Box>
    <Box flexGrow={1} flexShrink={1} minWidth={10}>
      <Text wrap="truncate-end" color={active ? theme.text : theme.todo}>
        {w.name}
        <Text color={theme.quaternary}> · {w.branch ?? `detached ${w.sha}`}</Text>
      </Text>
    </Box>
    <Box width={COLS.owner} flexShrink={0}>
      <OwnerText w={w} issue={issue} />
    </Box>
    <Box width={COLS.changes} flexShrink={0}>
      <ChangesCell w={w} />
    </Box>
    <Box width={COLS.base} flexShrink={0}>
      <BaseCell w={w} />
    </Box>
    <Box width={COLS.age} flexShrink={0} justifyContent="flex-end">
      <Text color={theme.tertiary}>{w.date ? ageOf(w.date, now) : ""}</Text>
    </Box>
  </Box>
);

const NAME_ROWS = 2;

type WorktreeHeaderParams = {
  w: WorktreeSummary;
  issue: TrackedIssue | null;
  base: string;
  width: number;
  now: number;
};

/** Fixed rows above the Worktrees pane's doc — one element per row, always the same count. */
export const worktreeHeader = ({ w, issue, base, width, now }: WorktreeHeaderParams): ReactElement[] => [
  <Box gap={1}>
    <OwnerText w={w} issue={issue} />
    {w.locked && <Text color={theme.high}>· locked</Text>}
  </Box>,
  ...fitLines(w.name, paneInnerWidth(width), NAME_ROWS).map((line) => (
    <Text color={theme.text} bold>
      {line || " "}
    </Text>
  )),
  <Text wrap="truncate-end">
    <Text color={theme.tertiary}>{w.branch ? "branch " : "detached at "}</Text>
    <Text color={theme.secondary}>{w.branch ?? ""}</Text>
    <Text color={theme.accentBright}> {w.sha}</Text>
  </Text>,
  <Text wrap="truncate-end">
    <Text color={theme.tertiary}>vs {base}: </Text>
    {w.ahead === null || w.behind === null ? (
      <Text color={theme.quaternary}>unknown</Text>
    ) : (
      <Text>
        <Text color={theme.inReview}>{w.ahead} ahead</Text>
        <Text color={theme.tertiary}> · </Text>
        <Text color={w.behind > 100 ? theme.high : theme.secondary}>{w.behind} behind</Text>
      </Text>
    )}
  </Text>,
  <ChangesCell w={w} />,
  slot(
    w.subject && (
      <Text wrap="truncate-end">
        <Text color={theme.todo}>{w.subject}</Text>
        <Text color={theme.tertiary}> · {ageOf(w.date, now)} ago</Text>
      </Text>
    ),
  ),
  <Text color={theme.quaternary} wrap="truncate-end">
    {w.path}
  </Text>,
];

const CHANGE_KIND: Record<string, string> = {
  M: "changed",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
  U: "conflict",
  "?": "untracked",
};

/** The pane's doc: the worktree's uncommitted changes. */
export const buildWorktreeDoc = (w: WorktreeSummary, width: number): DocLine[] =>
  sectionsDoc(
    [
      {
        title: `Uncommitted changes${w.changes.length ? ` (${w.changes.length})` : ""}`,
        markdown: w.changes.length
          ? w.changes
              .map((line) => {
                const code = line.slice(0, 2).trim()[0] ?? "";
                return `- ${CHANGE_KIND[code] ?? code}  ${line.slice(3)}`;
              })
              .join("\n")
          : null,
        empty: w.missing ? "Its folder is gone — `git worktree prune` would drop it." : "None — the worktree is clean.",
      },
    ],
    width,
  );
