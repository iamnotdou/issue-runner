import { Box, Text } from "ink";
import type { ReactElement } from "react";
import type { IssueSummary } from "../github";
import type { IssueStatus } from "../state";
import { theme } from "../theme";
import { isNoVerdict } from "../verdict";
import { Avatar } from "./avatar";
import type { IssueMatch, Range } from "./search";

export const PRIORITY_PREFIX = "priority: ";

export type Priority = "high" | "medium" | "low" | "none";

export const priorityOf = (issue: IssueSummary): Priority => {
  const label = issue.labels.find((l) => l.name.startsWith(PRIORITY_PREFIX));
  const value = label?.name.slice(PRIORITY_PREFIX.length);
  return value === "high" || value === "medium" || value === "low" ? value : "none";
};

/** Linear's signal-bar priority glyph. */
export const PriorityGlyph = ({ priority }: { priority: Priority }): ReactElement => {
  if (priority === "none") return <Text color={theme.quaternary}>···</Text>;
  const lit = priority === "high" ? 3 : priority === "medium" ? 2 : 1;
  const bars = ["▂", "▄", "▆"];
  return (
    <Text>
      {bars.map((bar, i) => (
        <Text key={bar} color={i < lit ? (priority === "high" ? theme.high : theme.secondary) : theme.quaternary}>
          {bar}
        </Text>
      ))}
    </Text>
  );
};

const STATUS_STYLE: Record<IssueStatus, { glyph: string; color: string }> = {
  queued: { glyph: "○", color: theme.todo },
  fixing: { glyph: "◐", color: theme.inProgress },
  fixed: { glyph: "◑", color: theme.inReview },
  verifying: { glyph: "◕", color: theme.inReview },
  verified: { glyph: "●", color: theme.done },
  failed: { glyph: "⊘", color: theme.urgent },
  blocked: { glyph: "⊘", color: theme.high },
};

/** With the issue's `note`, a blocked issue whose verifier gave no verdict reads "no verdict". */
export const StatusBadge = ({ status, note = null }: { status: IssueStatus; note?: string | null }): ReactElement => {
  const { glyph, color } = STATUS_STYLE[status];
  return (
    <Text color={color}>
      {glyph} {isNoVerdict({ status, note }) ? "no verdict" : status}
    </Text>
  );
};

export const ageOf = (iso: string, now: number): string => {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d`;
  if (days < 60) return `${Math.floor(days / 7)}w`;
  return `${Math.floor(days / 30)}mo`;
};

/** `text` with the `ranges` a search matched drawn in the accent colour, bold. */
export const Highlighted = ({
  text,
  ranges,
  color,
}: {
  text: string;
  ranges: Range[];
  color: string;
}): ReactElement => {
  if (ranges.length === 0) return <Text color={color}>{text}</Text>;
  const parts: ReactElement[] = [];
  let at = 0;
  for (const r of ranges) {
    if (r.start > at)
      parts.push(
        <Text key={`t${at}`} color={color}>
          {text.slice(at, r.start)}
        </Text>,
      );
    parts.push(
      <Text key={`h${r.start}`} color={theme.inProgress} bold underline>
        {text.slice(r.start, r.end)}
      </Text>,
    );
    at = r.end;
  }
  if (at < text.length)
    parts.push(
      <Text key={`t${at}`} color={color}>
        {text.slice(at)}
      </Text>,
    );
  return <>{parts}</>;
};

/** `author → assignee` (the first one, `+n` for more); just the author when nobody is assigned. */
export const People = ({ author, assignees }: { author: string; assignees: string[] }): ReactElement => (
  <Text wrap="truncate-end">
    <Avatar login={author} size="row" />{" "}
    {/* The assignee matters more: a long author name is cut so it stays visible. */}
    <Text color={theme.tertiary}>{assignees.length > 0 && author.length > 8 ? `${author.slice(0, 7)}…` : author}</Text>
    {assignees.length > 0 && (
      <>
        <Text color={theme.quaternary}> → </Text>
        <Avatar login={assignees[0] as string} size="row" /> <Text color={theme.secondary}>{assignees[0]}</Text>
        {assignees.length > 1 && <Text color={theme.tertiary}> +{assignees.length - 1}</Text>}
      </>
    )}
  </Text>
);

type IssueRowProps = {
  issue: IssueSummary;
  active: boolean;
  selected: boolean;
  status: IssueStatus | null;
  now: number;
  wide: boolean;
  /** Room for the `author → assignee` column (it needs less than the labels). */
  roomy: boolean;
  /** What a search matched, to highlight. */
  match?: IssueMatch | null;
};

export const IssueRow = ({ issue, active, selected, status, now, wide, roomy, match }: IssueRowProps): ReactElement => {
  const labels = issue.labels.filter((l) => !l.name.startsWith(PRIORITY_PREFIX));
  // Matched labels first, so a search hit is never hidden behind "+n".
  const hit = (name: string): boolean => (match?.labels[name]?.length ?? 0) > 0;
  const shown = [...labels.filter((l) => hit(l.name)), ...labels.filter((l) => !hit(l.name))].slice(0, 2);
  const rest = labels.length - shown.length;
  return (
    <Box backgroundColor={active ? theme.rowSelected : undefined} paddingX={1} gap={1}>
      <Box width={1} flexShrink={0}>
        <Text color={theme.accentBright}>{active ? "▍" : " "}</Text>
      </Box>
      <Box width={1} flexShrink={0}>
        <Text color={selected ? theme.accentBright : active ? theme.tertiary : theme.quaternary}>
          {selected ? "◉" : "○"}
        </Text>
      </Box>
      <Box width={3} flexShrink={0}>
        <PriorityGlyph priority={priorityOf(issue)} />
      </Box>
      <Box width={5} flexShrink={0}>
        <Text color={theme.tertiary}>#{issue.number}</Text>
      </Box>
      <Box flexGrow={1} flexShrink={1} minWidth={10}>
        <Text wrap="truncate-end">
          <Highlighted
            text={issue.title}
            ranges={match?.title ?? []}
            color={active || selected ? theme.text : theme.todo}
          />
          {match?.inBody && <Text color={theme.tertiary}> · in description</Text>}
        </Text>
      </Box>
      {roomy && (
        <Box width={28} flexShrink={0}>
          <People author={issue.author.login} assignees={issue.assignees.map((a) => a.login)} />
        </Box>
      )}
      {wide && (
        <Box width={26} flexShrink={0} justifyContent="flex-end" gap={1}>
          {shown.map((l) => (
            <Text key={l.name} wrap="truncate-end">
              <Text color={`#${l.color}`}>●</Text>
              <Text> </Text>
              <Highlighted text={l.name} ranges={match?.labels[l.name] ?? []} color={theme.secondary} />
            </Text>
          ))}
          {rest > 0 && <Text color={theme.tertiary}>+{rest}</Text>}
        </Box>
      )}
      <Box width={12} flexShrink={0}>
        {status ? <StatusBadge status={status} /> : <Text> </Text>}
      </Box>
      <Box width={4} flexShrink={0} justifyContent="flex-end">
        <Text color={theme.tertiary}>{ageOf(issue.updatedAt, now)}</Text>
      </Box>
    </Box>
  );
};
