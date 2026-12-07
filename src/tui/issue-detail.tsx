import { Box, Text } from "ink";
import type { ReactElement } from "react";
import type { IssueSummary } from "../github";
import type { SessionLiveness } from "../launch";
import type { TrackedIssue } from "../state";
import { theme } from "../theme";
import { Avatar } from "./avatar";
import { LiveBadge, PrBadge } from "./badges";
import { ageOf, PRIORITY_PREFIX, PriorityGlyph, priorityOf, StatusBadge } from "./issue-row";
import type { DocLine } from "./markdown-lines";
import { markdownLines } from "./markdown-lines";
import { slot, titleRows } from "./scroll-pane";
import type { IssueComment } from "./use-issue-comments";

type BuildDocParams = {
  issue: IssueSummary;
  report: string | null;
  comments: IssueComment[] | null;
  commentsLoading: boolean;
  width: number;
};

/** The scrollable part of the Issues pane: session report (if any), description, comments. */
export const buildDoc = ({ issue, report, comments, commentsLoading, width }: BuildDocParams): DocLine[] => {
  const section = (title: string): DocLine[] => [
    { text: "", kind: "blank" },
    { text: title.toUpperCase(), kind: "meta" },
  ];
  const doc: DocLine[] = [];
  if (report) doc.push(...section("Session report"), ...markdownLines(report, width));
  doc.push(...section("Description"));
  doc.push(
    ...(issue.body.trim() ? markdownLines(issue.body, width) : [{ text: "No description.", kind: "quote" as const }]),
  );
  if (comments === null) {
    if (commentsLoading) doc.push(...section("Comments"), { text: "Loading…", kind: "quote" });
  } else if (comments.length > 0) {
    doc.push(...section(`Comments · ${comments.length}`));
    for (const c of comments) {
      doc.push({ text: "", kind: "blank" }, { text: `@${c.author.login}`, kind: "heading" });
      doc.push(...markdownLines(c.body, width));
    }
  }
  return doc.slice(1);
};

type IssueHeaderParams = {
  issue: IssueSummary;
  tracked: TrackedIssue | undefined;
  liveness: SessionLiveness | undefined;
  width: number;
  now: number;
};

/** Fixed rows above the Issues pane's doc — one element per row. */
export const issueHeader = ({ issue, tracked, liveness, width, now }: IssueHeaderParams): ReactElement[] => {
  const labels = issue.labels.filter((l) => !l.name.startsWith(PRIORITY_PREFIX));
  const priority = priorityOf(issue);
  const rows: ReactElement[] = [
    <Box gap={1}>
      <Text color={theme.tertiary}>#{issue.number}</Text>
      <Text color={theme.inReview}>open</Text>
      <Text color={theme.quaternary}>·</Text>
      <Text color={theme.tertiary}>updated {ageOf(issue.updatedAt, now)} ago</Text>
    </Box>,
    ...titleRows(issue.title, width),
    // Two rows beside the author's 4×2 photo: who opened it, who it's assigned to.
    <Box gap={1}>
      <Avatar login={issue.author.login} size="pane" row={0} />
      <Text wrap="truncate-end">
        <Text color={theme.tertiary}>opened by </Text>
        <Text color={theme.secondary}>@{issue.author.login}</Text>
      </Text>
    </Box>,
    <Box gap={1}>
      <Avatar login={issue.author.login} size="pane" row={1} />
      {issue.assignees.length > 0 ? (
        <Text wrap="truncate-end">
          <Text color={theme.tertiary}>assigned to </Text>
          {issue.assignees.map((a, i) => (
            <Text key={a.login}>
              {i > 0 ? " " : ""}
              <Avatar login={a.login} size="row" /> <Text color={theme.secondary}>@{a.login}</Text>
            </Text>
          ))}
        </Text>
      ) : (
        <Text color={theme.quaternary}>unassigned</Text>
      )}
    </Box>,
    <Box gap={2}>
      {priority !== "none" && (
        <Text>
          <PriorityGlyph priority={priority} />
          <Text color={theme.secondary}> {priority}</Text>
        </Text>
      )}
      {labels.length === 0 && priority === "none" ? (
        <Text color={theme.quaternary}>No labels</Text>
      ) : (
        labels.map((l) => (
          <Text key={l.name} wrap="truncate-end">
            <Text color={`#${l.color}`}>●</Text>
            <Text color={theme.secondary}> {l.name}</Text>
          </Text>
        ))
      )}
    </Box>,
  ];
  // Fixed slots: the session row and its note keep their place on untracked issues.
  rows.push(
    slot(
      tracked && (
        <Box gap={2}>
          <StatusBadge status={tracked.status} note={tracked.note} />
          {tracked.skill && <Text color={theme.secondary}>{tracked.skill}</Text>}
          <LiveBadge liveness={liveness} />
          <PrBadge pr={tracked.pr} />
          {tracked.settledAt && <Text color={theme.tertiary}>settled</Text>}
        </Box>
      ),
    ),
    slot(
      tracked?.note && (
        <Text color={theme.high} wrap="truncate-end">
          {tracked.note}
        </Text>
      ),
    ),
  );
  return rows;
};
