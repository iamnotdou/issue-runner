// The Branches tab (4): every local and origin branch, read-only. A row says
// where the branch lives, how far it is from the base, its PR and how old it
// is; the pane shows its commits not on the base and the files it changes.
import { Box, Text } from "ink";
import type { ReactElement } from "react";
import type { BranchDetails, BranchSummary } from "../branches";
import { BRANCH_FILES_SHOWN } from "../branches";
import type { PullRequestSummary } from "../github";
import type { TrackedIssue } from "../state";
import { theme } from "../theme";
import { PR_STATE_COLOR, PrIcon, prIconState } from "./github-icons";
import { ageOf, Highlighted, StatusBadge } from "./issue-row";
import type { DocLine } from "./markdown-lines";
import { fitLines, paneInnerWidth, sectionsDoc, slot } from "./scroll-pane";
import type { Range } from "./search";

const COLS = { where: 7, base: 12, upstream: 7, pr: 8, age: 4 };

export const BranchesHeaderRow = ({ wide, base }: { wide: boolean; base: string }): ReactElement => (
  <Box paddingX={1} gap={1}>
    <Box width={1} flexShrink={0} />
    <Box flexGrow={1} minWidth={10}>
      <Text color={theme.quaternary}>BRANCH</Text>
    </Box>
    <Box width={COLS.where} flexShrink={0}>
      <Text color={theme.quaternary}>WHERE</Text>
    </Box>
    <Box width={COLS.base} flexShrink={0}>
      <Text color={theme.quaternary} wrap="truncate-end">
        VS {base.toUpperCase()}
      </Text>
    </Box>
    {wide && (
      <Box width={COLS.upstream} flexShrink={0}>
        <Text color={theme.quaternary}>PUSH</Text>
      </Box>
    )}
    <Box width={COLS.pr} flexShrink={0}>
      <Text color={theme.quaternary}>PR</Text>
    </Box>
    <Box width={COLS.age} flexShrink={0} justifyContent="flex-end">
      <Text color={theme.quaternary}>AGE</Text>
    </Box>
  </Box>
);

const whereOf = (b: BranchSummary): { text: string; color: string } =>
  b.local && b.remote
    ? { text: "both", color: theme.secondary }
    : b.local
      ? { text: "local", color: theme.inProgress }
      : { text: "origin", color: theme.tertiary };

/** ↑ commits only on the branch, ↓ commits only on the base; "merged" when nothing is ahead. */
const BaseCell = ({ b }: { b: BranchSummary }): ReactElement => {
  if (b.ahead === null || b.behind === null) return <Text color={theme.quaternary}>-</Text>;
  if (b.ahead === 0 && b.behind === 0) return <Text color={theme.tertiary}>= same</Text>;
  if (b.ahead === 0) return <Text color={PR_STATE_COLOR.merged}>merged</Text>;
  return (
    <Text>
      <Text color={theme.inReview}>↑{b.ahead}</Text>
      <Text color={b.behind > 100 ? theme.high : theme.tertiary}> ↓{b.behind}</Text>
    </Text>
  );
};

/** The local branch against its upstream: unpushed / unpulled commits, or a deleted upstream. */
const UpstreamCell = ({ b }: { b: BranchSummary }): ReactElement => {
  if (!b.local) return <Text color={theme.quaternary}>-</Text>;
  if (b.upstreamGone) return <Text color={theme.urgent}>gone</Text>;
  if (!b.upstream) return <Text color={theme.inProgress}>never</Text>;
  if (b.unpushed === 0 && b.unpulled === 0) return <Text color={theme.tertiary}>✓</Text>;
  return (
    <Text>
      {b.unpushed > 0 && <Text color={theme.inProgress}>↑{b.unpushed}</Text>}
      {b.unpulled > 0 && <Text color={theme.secondary}>↓{b.unpulled}</Text>}
    </Text>
  );
};

const PrCell = ({ pr }: { pr: PullRequestSummary | null }): ReactElement =>
  pr ? (
    <Text>
      <PrIcon state={prIconState(pr)} />
      <Text color={theme.tertiary}> #{pr.number}</Text>
    </Text>
  ) : (
    <Text color={theme.quaternary}>-</Text>
  );

type BranchRowProps = {
  b: BranchSummary;
  pr: PullRequestSummary | null;
  active: boolean;
  now: number;
  wide: boolean;
  ranges: Range[];
};

export const BranchRow = ({ b, pr, active, now, wide, ranges }: BranchRowProps): ReactElement => {
  const where = whereOf(b);
  return (
    <Box backgroundColor={active ? theme.rowSelected : undefined} paddingX={1} gap={1}>
      <Box width={1} flexShrink={0}>
        <Text color={theme.accentBright}>{active ? "▍" : b.current ? "●" : " "}</Text>
      </Box>
      <Box flexGrow={1} flexShrink={1} minWidth={10}>
        <Text wrap="truncate-end">
          <Highlighted
            text={b.name}
            ranges={ranges}
            color={active ? theme.text : b.local ? theme.todo : theme.secondary}
          />
          {b.worktree && <Text color={theme.quaternary}> · worktree</Text>}
        </Text>
      </Box>
      <Box width={COLS.where} flexShrink={0}>
        <Text color={where.color}>{where.text}</Text>
      </Box>
      <Box width={COLS.base} flexShrink={0}>
        <BaseCell b={b} />
      </Box>
      {wide && (
        <Box width={COLS.upstream} flexShrink={0}>
          <UpstreamCell b={b} />
        </Box>
      )}
      <Box width={COLS.pr} flexShrink={0}>
        <PrCell pr={pr} />
      </Box>
      <Box width={COLS.age} flexShrink={0} justifyContent="flex-end">
        <Text color={theme.tertiary}>{ageOf(b.date, now)}</Text>
      </Box>
    </Box>
  );
};

const NAME_ROWS = 2;

type BranchHeaderParams = {
  b: BranchSummary;
  pr: PullRequestSummary | null;
  issue: TrackedIssue | null;
  base: string;
  width: number;
  now: number;
};

/** Fixed rows above the Branches pane's doc — one element per row, always the same count. */
export const branchHeader = ({ b, pr, issue, base, width, now }: BranchHeaderParams): ReactElement[] => {
  const where = whereOf(b);
  const inner = paneInnerWidth(width);
  return [
    <Box gap={1}>
      <Text color={where.color}>
        {b.local && b.remote ? "local + origin" : where.text === "local" ? "local only" : "origin only"}
      </Text>
      {b.current && <Text color={theme.accentBright}>· checked out here</Text>}
      {b.worktree && !b.current && <Text color={theme.tertiary}>· in a worktree</Text>}
    </Box>,
    ...fitLines(b.name, inner, NAME_ROWS).map((line) => (
      <Text color={theme.text} bold>
        {line || " "}
      </Text>
    )),
    <Text wrap="truncate-end">
      <Text color={theme.tertiary}>vs {base}: </Text>
      {b.ahead === null || b.behind === null ? (
        <Text color={theme.quaternary}>unknown</Text>
      ) : b.ahead === 0 ? (
        <Text color={PR_STATE_COLOR.merged}>
          nothing ahead — {b.behind === 0 ? "same commit" : `merged, ${b.behind} behind`}
        </Text>
      ) : (
        <Text>
          <Text color={theme.inReview}>{b.ahead} ahead</Text>
          <Text color={theme.tertiary}> · </Text>
          <Text color={b.behind > 100 ? theme.high : theme.secondary}>{b.behind} behind</Text>
        </Text>
      )}
    </Text>,
    <Text wrap="truncate-end">
      <Text color={theme.tertiary}>upstream </Text>
      {!b.local ? (
        <Text color={theme.secondary}>origin/{b.name} (no local branch)</Text>
      ) : b.upstreamGone ? (
        <Text color={theme.urgent}>{b.upstream} — deleted on origin</Text>
      ) : !b.upstream ? (
        <Text color={theme.inProgress}>none — never pushed</Text>
      ) : (
        <Text>
          <Text color={theme.secondary}>{b.upstream}</Text>
          <Text color={b.unpushed || b.unpulled ? theme.inProgress : theme.tertiary}>
            {b.unpushed === 0 && b.unpulled === 0
              ? " · in sync"
              : `${b.unpushed ? ` · ${b.unpushed} not pushed` : ""}${b.unpulled ? ` · ${b.unpulled} not pulled` : ""}`}
          </Text>
        </Text>
      )}
    </Text>,
    <Text wrap="truncate-end">
      <Text color={theme.accentBright}>{b.sha} </Text>
      <Text color={theme.todo}>{b.subject}</Text>
    </Text>,
    <Text wrap="truncate-end">
      <Text color={theme.secondary}>{b.author}</Text>
      <Text color={theme.tertiary}> · {ageOf(b.date, now)} ago</Text>
    </Text>,
    slot(
      pr && (
        <Text wrap="truncate-end">
          <PrIcon state={prIconState(pr)} />
          <Text color={PR_STATE_COLOR[prIconState(pr)]}>
            {" "}
            PR #{pr.number} {prIconState(pr)}
          </Text>
          <Text color={theme.tertiary}> {pr.title}</Text>
          <Text color={theme.quaternary}> · P goes there</Text>
        </Text>
      ),
    ),
    slot(
      issue && (
        <Box gap={1}>
          <Text color={theme.tertiary}>issue #{issue.number}</Text>
          <StatusBadge status={issue.status} note={issue.note} />
          <Text color={theme.quaternary}>· I goes there</Text>
        </Box>
      ),
    ),
    slot(
      b.worktree && (
        <Text color={theme.quaternary} wrap="truncate-end">
          {b.worktree}
        </Text>
      ),
    ),
  ];
};

const FILE_STATUS: Record<string, string> = {
  A: "added",
  M: "changed",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "type",
};

/** The pane's doc: commits not on the base, files changed, the last commit's message. */
export const buildBranchDoc = (
  d: BranchDetails | null,
  loading: boolean,
  b: BranchSummary,
  width: number,
): DocLine[] => {
  if (!d) return [{ text: loading ? "Reading the branch…" : "", kind: "meta" }];
  const commits =
    d.commits.length === 0
      ? null
      : d.commits.map((c) => `- ${c.sha} ${c.subject} — ${c.author}, ${ageOf(c.date, Date.now())}`).join("\n") +
        (b.ahead !== null && b.ahead > d.commits.length ? `\n\n…and ${b.ahead - d.commits.length} older` : "");
  const files =
    d.files.length === 0
      ? null
      : [
          d.shortstat,
          "",
          ...d.files.slice(0, BRANCH_FILES_SHOWN).map((line) => {
            const [status = "", ...paths] = line.split("\t");
            return `- ${FILE_STATUS[status[0] ?? ""] ?? status}  ${paths.join(" → ")}`;
          }),
          ...(d.files.length > BRANCH_FILES_SHOWN ? ["", "…and more"] : []),
        ].join("\n");
  return sectionsDoc(
    [
      {
        title: `Commits not on ${d.base}${b.ahead ? ` (${b.ahead})` : ""}`,
        markdown: commits,
        empty: `None — everything here is on ${d.base}.`,
      },
      { title: `Files changed vs ${d.base}`, markdown: files, empty: "None." },
      { title: "Last commit message", markdown: d.lastMessage, empty: "—" },
    ],
    width,
  );
};
