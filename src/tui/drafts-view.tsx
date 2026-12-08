// The Drafts tab (7): what `issues find` left for you to judge. A row is one
// finding; the pane shows the markdown that would be opened as the issue.
// `o` opens it on GitHub (after asking), `x` rejects it, `f` starts a run.
import { Box, Text } from "ink";
import type { ReactElement } from "react";
import type { DraftJson, FindRunJson } from "../json";
import { theme } from "../theme";
import { shortUsd } from "../usage";
import { ageOf } from "./issue-row";
import { fitLines, paneInnerWidth, slot } from "./scroll-pane";

const COLS = { id: 4, severity: 6, lens: 6, flags: 9, age: 4 };

/** The tab's icon: a magnifier, or a plain sign where the icon font is off. */
export const findGlyph = (): string => (process.env.ISSUE_RUNNER_ICONS !== "plain" ? "\u{f422}" : "⌕");

const SEVERITY_COLOR: Record<DraftJson["severity"], string> = {
  high: theme.urgent,
  medium: theme.high,
  low: theme.tertiary,
};

export const DraftsHeaderRow = (): ReactElement => (
  <Box paddingX={1} gap={1}>
    <Box width={1} flexShrink={0} />
    <Box width={COLS.id} flexShrink={0}>
      <Text color={theme.quaternary}>ID</Text>
    </Box>
    <Box width={COLS.severity} flexShrink={0}>
      <Text color={theme.quaternary}>SEV</Text>
    </Box>
    <Box width={COLS.lens} flexShrink={0}>
      <Text color={theme.quaternary}>LENS</Text>
    </Box>
    <Box flexGrow={1} minWidth={10}>
      <Text color={theme.quaternary}>FINDING</Text>
    </Box>
    <Box width={COLS.flags} flexShrink={0}>
      <Text color={theme.quaternary}> </Text>
    </Box>
    <Box width={COLS.age} flexShrink={0} justifyContent="flex-end">
      <Text color={theme.quaternary}>AGE</Text>
    </Box>
  </Box>
);

/** Waiting, opened as an issue, or rejected. */
const StateText = ({ d }: { d: DraftJson }): ReactElement =>
  d.status === "opened" ? (
    <Text color={theme.inReview}>{d.issue ? `#${d.issue.number}` : "opened"}</Text>
  ) : d.status === "rejected" ? (
    <Text color={theme.quaternary}>rejected</Text>
  ) : d.private ? (
    <Text color={theme.urgent}>private</Text>
  ) : d.checked ? (
    <Text> </Text>
  ) : (
    <Text color={theme.high}>unchecked</Text>
  );

export const DraftRow = ({ d, active, now }: { d: DraftJson; active: boolean; now: number }): ReactElement => {
  const decided = d.status !== "pending";
  return (
    <Box backgroundColor={active ? theme.rowSelected : undefined} paddingX={1} gap={1}>
      <Box width={1} flexShrink={0}>
        <Text color={theme.accentBright}>{active ? "▍" : " "}</Text>
      </Box>
      <Box width={COLS.id} flexShrink={0}>
        <Text color={theme.tertiary}>{d.id}</Text>
      </Box>
      <Box width={COLS.severity} flexShrink={0}>
        <Text color={decided ? theme.quaternary : SEVERITY_COLOR[d.severity]}>{d.severity}</Text>
      </Box>
      <Box width={COLS.lens} flexShrink={0}>
        <Text color={theme.tertiary}>{d.lens}</Text>
      </Box>
      <Box flexGrow={1} flexShrink={1} minWidth={10}>
        <Text wrap="truncate-end" color={decided ? theme.quaternary : active ? theme.text : theme.todo}>
          {d.title}
        </Text>
      </Box>
      <Box width={COLS.flags} flexShrink={0}>
        <StateText d={d} />
      </Box>
      <Box width={COLS.age} flexShrink={0} justifyContent="flex-end">
        <Text color={theme.tertiary}>{ageOf(d.createdAt, now)}</Text>
      </Box>
    </Box>
  );
};

/** The line under the tabs: the run that is going, or how the last one ended. */
export const runLine = (run: FindRunJson | null, now: number): string => {
  if (!run) return "No find run yet — f starts one";
  const cost = run.cost && run.cost.tokens > 0 ? ` · ${shortUsd(run.cost.usd)}` : "";
  const lenses = run.lenses.join(", ");
  if (run.phase === "finding") return `Finder is working (${lenses}) for ${ageOf(run.startedAt, now)}${cost}`;
  if (run.phase === "checking") return `Sceptic is checking the findings (${lenses})${cost}`;
  const r = run.result;
  const how = [
    `${r?.drafts.length ?? 0} draft${r?.drafts.length === 1 ? "" : "s"}`,
    r?.dropped.length ? `${r.dropped.length} dropped` : "",
    r?.malformed ? `${r.malformed} malformed` : "",
    r?.stopped ?? "",
    r?.problem ?? "",
  ]
    .filter(Boolean)
    .join(" · ");
  return `Last run ${ageOf(run.startedAt, now)} ago (${lenses})${cost}: ${how}`;
};

const TITLE_ROWS = 2;

/** Fixed rows above the Drafts pane's doc — one element per row, always the same count. */
export const draftHeader = (d: DraftJson, width: number, now: number): ReactElement[] => [
  <Text wrap="truncate-end">
    <Text color={theme.tertiary}>draft {d.id} · </Text>
    <Text color={SEVERITY_COLOR[d.severity]}>{d.severity}</Text>
    <Text color={theme.tertiary}> · {d.lens}</Text>
    {d.private && <Text color={theme.urgent}> · security: not opened in public without --public</Text>}
    {!d.checked && <Text color={theme.high}> · not checked by a sceptic</Text>}
  </Text>,
  ...fitLines(d.title, paneInnerWidth(width), TITLE_ROWS).map((line) => (
    <Text color={theme.text} bold>
      {line || " "}
    </Text>
  )),
  slot(
    d.where.length > 0 && (
      <Text wrap="truncate-end" color={theme.accentBright}>
        {d.where.join(", ")}
      </Text>
    ),
  ),
  d.status === "opened" ? (
    <Text wrap="truncate-end" color={theme.inReview}>
      {d.issue ? `opened as #${d.issue.number} · ${d.issue.url}` : "opened — gh did not say which issue it became"}
    </Text>
  ) : d.status === "rejected" ? (
    <Text wrap="truncate-end" color={theme.tertiary}>
      rejected{d.rejectedNote ? `: ${d.rejectedNote}` : ""}
    </Text>
  ) : (
    <Text color={theme.tertiary}>waiting for you · found {ageOf(d.createdAt, now)} ago</Text>
  ),
  <Text color={theme.quaternary} wrap="truncate-end">
    {d.file}
  </Text>,
];
