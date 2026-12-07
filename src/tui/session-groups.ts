// The Sessions list in sections: what is running, what waits, what needs you,
// what is merged. Pure, so the order and the scrolling are tested
// (test/session-groups.test.ts).
import type { TrackedIssue } from "../state";

export type SessionGroup = "running" | "waiting" | "needs-you" | "merged" | "closed" | "settled";

export const GROUP_ORDER: SessionGroup[] = ["running", "waiting", "needs-you", "merged", "closed", "settled"];

export const GROUP_LABEL: Record<SessionGroup, string> = {
  running: "Running",
  waiting: "Waiting",
  "needs-you": "Needs you",
  merged: "Merged",
  closed: "PR closed",
  settled: "Settled",
};

/** A merged PR wins over the issue's last status: a `failed` issue whose PR merged is done. */
export const groupOf = (issue: TrackedIssue): SessionGroup => {
  if (issue.settledAt) return "settled";
  if (issue.pr?.state === "MERGED") return "merged";
  if (issue.pr?.state === "CLOSED") return "closed";
  if (issue.status === "fixing" || issue.status === "verifying") return "running";
  if (issue.status === "queued") return "waiting";
  return "needs-you";
};

/** Sections in GROUP_ORDER; inside one, the order the list came in. */
export const sortByGroup = (issues: TrackedIssue[]): TrackedIssue[] =>
  issues
    .map((issue, i) => ({ issue, i, g: GROUP_ORDER.indexOf(groupOf(issue)) }))
    .sort((a, b) => a.g - b.g || a.i - b.i)
    .map((x) => x.issue);

export type SessionListRow =
  | { type: "group"; group: SessionGroup; count: number }
  | { type: "issue"; issue: TrackedIssue; index: number };

/** A section title before each group, then its issues; `index` is the issue's place in `sorted`. */
export const groupedRows = (sorted: TrackedIssue[]): SessionListRow[] => {
  const rows: SessionListRow[] = [];
  let last: SessionGroup | null = null;
  sorted.forEach((issue, index) => {
    const group = groupOf(issue);
    if (group !== last) {
      rows.push({ type: "group", group, count: sorted.filter((t) => groupOf(t) === group).length });
      last = group;
    }
    rows.push({ type: "issue", issue, index });
  });
  return rows;
};

/**
 * The rows that fit in `height`. The list keeps its offset and cursor in
 * issues; the titles take rows too, so the window starts at the offset's issue
 * (with its title when it opens a section) and moves down when the cursor
 * would fall below it.
 */
export const visibleRows = (
  rows: SessionListRow[],
  offset: number,
  cursor: number,
  height: number,
): SessionListRow[] => {
  const rowOf = (index: number): number => rows.findIndex((r) => r.type === "issue" && r.index === index);
  let start = Math.max(0, rowOf(offset));
  if (start > 0 && rows[start - 1]?.type === "group") start -= 1;
  const cursorRow = rowOf(cursor);
  if (cursorRow >= start + height) start = cursorRow - height + 1;
  if (cursorRow >= 0 && cursorRow < start) start = cursorRow;
  return rows.slice(start, start + height);
};
