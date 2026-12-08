// The Activity tab (5): what happened to your issues and PRs, newest first,
// grouped by day. Each kind of event has its own icon and colour; events of
// one issue a few minutes apart fold into one row ("fixer done → verifying →
// verified"), `enter` unfolds it. Rows you haven't seen yet carry a dot.
import { Box, Text } from "ink";
import type { ReactElement } from "react";
import type { ActivityEvent, EventKind } from "../events";
import { PROBLEM_KINDS } from "../events";
import { theme } from "../theme";
import { GITHUB_COLOR } from "./github-icons";
import { ageOf } from "./issue-row";
import type { DocLine } from "./markdown-lines";
import { fitLines, paneInnerWidth, slot } from "./scroll-pane";

const NERD = process.env.ISSUE_RUNNER_ICONS !== "plain";
const icon = (nerd: string, plain: string): string => (NERD ? nerd : plain);

type KindStyle = { icon: string; color: string; label: string };

const STYLE: Record<EventKind, KindStyle> = {
  tracked: { icon: icon("\u{f41b}", "○"), color: theme.secondary, label: "tracked" },
  waiting: { icon: icon("\u{f4e3}", "◷"), color: theme.tertiary, label: "waiting" },
  "fixer-started": { icon: icon("\u{f500}", "▶"), color: theme.inProgress, label: "fixer started" },
  "fixer-done": { icon: icon("\u{f45e}", "☑"), color: theme.accentBright, label: "fixer done" },
  blocked: { icon: icon("\u{f46e}", "■"), color: theme.high, label: "stuck" },
  "verify-started": { icon: icon("\u{f441}", "◉"), color: theme.accent, label: "verifying" },
  verified: { icon: icon("\u{f4a1}", "✔"), color: theme.inReview, label: "verified" },
  "verify-failed": { icon: icon("\u{f46a}", "↻"), color: theme.high, label: "verify failed" },
  failed: { icon: icon("\u{f530}", "✗"), color: theme.urgent, label: "failed" },
  "sent-back": { icon: icon("\u{f4a8}", "↩"), color: theme.high, label: "sent back" },
  "pr-opened": { icon: icon("\u{f407}", "⇅"), color: GITHUB_COLOR.open, label: "PR opened" },
  "pr-ready": { icon: icon("\u{f407}", "⇅"), color: GITHUB_COLOR.open, label: "PR ready" },
  "pr-pushed": { icon: icon("\u{f40a}", "↑"), color: theme.accentBright, label: "pushed" },
  "checks-failed": { icon: icon("\u{f52f}", "✗"), color: theme.urgent, label: "checks fail" },
  "checks-passed": { icon: icon("\u{f49e}", "✓"), color: theme.inReview, label: "checks pass" },
  "review-started": { icon: icon("\u{f441}", "◉"), color: theme.accentBright, label: "AI review" },
  "review-verdict": { icon: icon("\u{f510}", "◆"), color: theme.accentBright, label: "AI verdict" },
  "review-cancelled": { icon: icon("\u{f467}", "⊘"), color: theme.tertiary, label: "review cancelled" },
  "blind-review": { icon: icon("\u{f4c5}", "◌"), color: theme.accent, label: "blind review" },
  approved: { icon: icon("\u{f496}", "✓"), color: theme.inReview, label: "approved" },
  "auto-merge": { icon: icon("\u{f427}", "⇢"), color: GITHUB_COLOR.merged, label: "auto-merge" },
  merged: { icon: icon("\u{f419}", "⇉"), color: GITHUB_COLOR.merged, label: "merged" },
  "merge-failed": { icon: icon("\u{f421}", "⚠"), color: theme.urgent, label: "merge failed" },
  "pr-closed": { icon: icon("\u{f4dc}", "⊘"), color: GITHUB_COLOR.closed, label: "PR closed" },
  settled: { icon: icon("\u{f411}", "▣"), color: theme.tertiary, label: "settled" },
  unsettled: { icon: icon("\u{f41c}", "↺"), color: theme.secondary, label: "unsettled" },
  discarded: { icon: icon("\u{f48e}", "✕"), color: theme.tertiary, label: "discarded" },
  recovered: { icon: icon("\u{f41c}", "↺"), color: theme.inProgress, label: "recovered" },
  "plan-approved": { icon: icon("\u{f42e}", "✓"), color: theme.done, label: "plan ok" },
  "plan-rejected": { icon: icon("\u{f467}", "↩"), color: theme.high, label: "plan back" },
  released: { icon: icon("\u{f41c}", "↺"), color: theme.inProgress, label: "released" },
  "find-started": { icon: icon("\u{f422}", "⌕"), color: theme.accent, label: "find" },
  "find-finished": { icon: icon("\u{f422}", "⌕"), color: theme.accentBright, label: "find done" },
  "draft-opened": { icon: icon("\u{f41b}", "○"), color: GITHUB_COLOR.open, label: "draft opened" },
  "draft-rejected": { icon: icon("\u{f467}", "⊘"), color: theme.tertiary, label: "draft rejected" },
  problem: { icon: icon("\u{f421}", "⚠"), color: theme.high, label: "problem" },
};

/** An AI verdict is coloured by what it says. */
const verdictColor = (text: string): string =>
  /^MERGE/i.test(text)
    ? theme.inReview
    : /^CHANGES/i.test(text)
      ? theme.high
      : /^BLOCKED/i.test(text)
        ? theme.urgent
        : /^WAIT/i.test(text)
          ? theme.inProgress
          : theme.accentBright;

export const styleOf = (e: ActivityEvent): KindStyle => {
  const s = STYLE[e.kind];
  if (e.kind === "review-verdict") return { ...s, color: verdictColor(e.text) };
  if (e.kind === "pr-opened" && e.text === "draft")
    return { ...s, icon: icon("\u{f4dd}", "◌"), color: GITHUB_COLOR.draft };
  return s;
};

export const activityGlyph = (): string => icon("\u{f469}", "∿");

// ── Filters ─────────────────────────────────────────────────────────────────

export const ACTIVITY_FILTERS = ["all", "problems", "prs", "sessions"] as const;
export type ActivityFilter = (typeof ACTIVITY_FILTERS)[number];

const PR_KINDS: ReadonlySet<EventKind> = new Set([
  "pr-opened",
  "pr-ready",
  "pr-pushed",
  "checks-failed",
  "checks-passed",
  "review-started",
  "review-verdict",
  "review-cancelled",
  "approved",
  "auto-merge",
  "merged",
  "merge-failed",
  "pr-closed",
]);

export const FILTER_LABEL: Record<ActivityFilter, string> = {
  all: "everything",
  problems: "problems only",
  prs: "PRs and merges",
  sessions: "sessions",
};

export const passesFilter = (e: ActivityEvent, f: ActivityFilter): boolean =>
  f === "all"
    ? true
    : f === "problems"
      ? PROBLEM_KINDS.has(e.kind) || (e.kind === "review-verdict" && /^(CHANGES|BLOCKED)/i.test(e.text))
      : f === "prs"
        ? PR_KINDS.has(e.kind)
        : !PR_KINDS.has(e.kind);

export const isProblem = (e: ActivityEvent): boolean => passesFilter(e, "problems");

// ── Display items: day headers, bunched rows, unfolded children ─────────────

const BUNCH_GAP_MS = 15 * 60_000;

export const subjectKey = (e: ActivityEvent): string => (e.issue ? `i${e.issue}` : `p${e.pr ?? 0}`);

const dayKey = (iso: string): string => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

export const dayLabel = (iso: string, now: number): string => {
  const d = new Date(iso);
  const today = new Date(now);
  const yesterday = new Date(now - 86_400_000);
  const name = d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  if (dayKey(iso) === dayKey(today.toISOString())) return `Today · ${name}`;
  if (dayKey(iso) === dayKey(yesterday.toISOString())) return `Yesterday · ${name}`;
  return name;
};

export type ActivityItem =
  | { type: "day"; key: string; label: string; events: ActivityEvent[] }
  | { type: "row"; key: string; events: ActivityEvent[]; child: boolean; bunched: boolean };

/** Newest-first events → day headers and rows; a run of one subject's events within 15 min is one row. */
export const activityItems = (events: ActivityEvent[], expanded: ReadonlySet<string>, now: number): ActivityItem[] => {
  const bunches: ActivityEvent[][] = [];
  for (const e of events) {
    const last = bunches[bunches.length - 1];
    const prev = last?.[last.length - 1];
    if (
      last &&
      prev &&
      subjectKey(prev) === subjectKey(e) &&
      dayKey(prev.at) === dayKey(e.at) &&
      Date.parse(prev.at) - Date.parse(e.at) <= BUNCH_GAP_MS
    ) {
      last.push(e);
    } else bunches.push([e]);
  }
  const items: ActivityItem[] = [];
  let header: Extract<ActivityItem, { type: "day" }> | null = null;
  for (const bunch of bunches) {
    const first = bunch[0];
    if (!first) continue;
    if (!header || header.key !== `d${dayKey(first.at)}`) {
      header = { type: "day", key: `d${dayKey(first.at)}`, label: dayLabel(first.at, now), events: [] };
      items.push(header);
    }
    header.events.push(...bunch);
    const key = `${subjectKey(first)}@${first.at}`;
    items.push({ type: "row", key, events: bunch, child: false, bunched: bunch.length > 1 });
    if (bunch.length > 1 && expanded.has(key)) {
      for (const e of bunch)
        items.push({ type: "row", key: `${key}/${e.at}/${e.kind}`, events: [e], child: true, bunched: false });
    }
  }
  return items;
};

// ── Rows ────────────────────────────────────────────────────────────────────

const time = (iso: string): string => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** The detail after the label, or "" when it only repeats the label. gh's "X " error prefix is dropped. */
export const detailOf = (e: ActivityEvent): string => {
  const text = e.text.replace(/^X\s+/, "");
  return text.toLowerCase() === STYLE[e.kind].label.toLowerCase() ? "" : text;
};

const subjectText = (e: ActivityEvent): string => (e.issue ? `#${e.issue}` : e.pr ? `PR ${e.pr}` : "");

export const DayRow = ({
  label,
  events,
  active,
  newCount,
}: {
  label: string;
  events: ActivityEvent[];
  active: boolean;
  newCount: number;
}): ReactElement => {
  const problems = events.filter(isProblem).length;
  const merged = events.filter((e) => e.kind === "merged").length;
  return (
    <Box backgroundColor={active ? theme.rowSelected : undefined} paddingX={1} gap={1}>
      <Box width={1} flexShrink={0}>
        <Text color={theme.accentBright}>{active ? "▍" : " "}</Text>
      </Box>
      <Box flexShrink={0}>
        <Text color={theme.text} bold>
          {label.toUpperCase()}
        </Text>
      </Box>
      <Box flexGrow={1} flexShrink={1} minWidth={0} height={1} overflow="hidden">
        <Text color={theme.border}>{"─".repeat(200)}</Text>
      </Box>
      <Box flexShrink={0}>
        <Text>
          <Text color={theme.tertiary}>{events.length} events</Text>
          {merged > 0 && <Text color={GITHUB_COLOR.merged}> · {merged} merged</Text>}
          {problems > 0 && <Text color={theme.urgent}> · {problems} problems</Text>}
          {newCount > 0 && <Text color={theme.accentBright}> · {newCount} new</Text>}
        </Text>
      </Box>
    </Box>
  );
};

type ActivityRowProps = {
  events: ActivityEvent[];
  child: boolean;
  bunched: boolean;
  expanded: boolean;
  active: boolean;
  isNew: boolean;
  title: string | null;
};

export const ActivityRow = ({
  events,
  child,
  bunched,
  expanded,
  active,
  isNew,
  title,
}: ActivityRowProps): ReactElement => {
  const newest = events[0];
  if (!newest) return <Text> </Text>;
  const s = styleOf(newest);
  const chain = [...events].reverse();
  const spanMin = Math.round((Date.parse(newest.at) - Date.parse(chain[0]?.at ?? newest.at)) / 60_000);
  return (
    <Box backgroundColor={active ? theme.rowSelected : undefined} paddingX={1} gap={1}>
      <Box width={1} flexShrink={0}>
        <Text color={theme.accentBright}>{active ? "▍" : isNew ? "•" : " "}</Text>
      </Box>
      <Box width={6} flexShrink={0}>
        <Text color={child ? theme.quaternary : isNew ? theme.text : theme.tertiary}>
          {child ? "  │" : `${newest.approx ? "≈" : " "}${time(newest.at)}`}
        </Text>
      </Box>
      <Box width={1} flexShrink={0}>
        <Text color={s.color}>{s.icon}</Text>
      </Box>
      <Box width={7} flexShrink={0}>
        <Text color={child ? theme.quaternary : theme.tertiary}>{child ? time(newest.at) : subjectText(newest)}</Text>
      </Box>
      <Box flexGrow={1} flexShrink={1} minWidth={10}>
        {bunched ? (
          <Text wrap="truncate-end">
            {chain.map((e, i) => (
              <Text key={`${e.at}${e.kind}`}>
                {i > 0 && <Text color={theme.quaternary}> → </Text>}
                <Text color={styleOf(e).color} bold={isNew && i === chain.length - 1}>
                  {styleOf(e).label}
                </Text>
              </Text>
            ))}
            <Text color={theme.tertiary}>
              {"  "}
              {spanMin > 0 ? `${spanMin} min` : ""} {expanded ? "▾" : "▸"}
            </Text>
            {title && <Text color={theme.quaternary}>{`  ${title}`}</Text>}
          </Text>
        ) : (
          <Text wrap="truncate-end">
            <Text color={s.color} bold={isNew}>
              {s.label}
            </Text>
            {detailOf(newest) && <Text color={child ? theme.tertiary : theme.secondary}> · {detailOf(newest)}</Text>}
            {title && !child && <Text color={theme.quaternary}>{`  ${title}`}</Text>}
          </Text>
        )}
      </Box>
    </Box>
  );
};

// ── Pane ────────────────────────────────────────────────────────────────────

const when = (iso: string, now: number): string =>
  `${new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · ${ageOf(iso, now)} ago`;

type EventHeaderParams = {
  events: ActivityEvent[];
  title: string | null;
  /** What the issue / PR is now (a status badge or PR state). */
  now: ReactElement | null;
  width: number;
  nowMs: number;
};

/** Fixed rows above the pane's doc for one event (or a bunch: its newest). */
export const eventHeader = ({ events, title, now, width, nowMs }: EventHeaderParams): ReactElement[] => {
  const e = events[0];
  if (!e) return [];
  const s = styleOf(e);
  const inner = paneInnerWidth(width);
  return [
    <Box gap={1}>
      <Text color={s.color}>{s.icon}</Text>
      <Text color={s.color} bold>
        {events.length > 1 ? `${events.length} events` : s.label}
      </Text>
      {e.approx && <Text color={theme.tertiary}>≈ rebuilt from file times</Text>}
    </Box>,
    ...fitLines(`${subjectText(e)}${title ? `  ${title}` : ""}`, inner, 2).map((line) => (
      <Text color={theme.text} bold>
        {line || " "}
      </Text>
    )),
    <Text color={theme.tertiary}>{when(e.at, nowMs)}</Text>,
    ...fitLines(
      events.length > 1
        ? events
            .map((x) => styleOf(x).label)
            .reverse()
            .join(" → ")
        : detailOf(e),
      inner,
      2,
    ).map((line) => <Text color={theme.secondary}>{line || " "}</Text>),
    slot(
      now && (
        <Box gap={1}>
          <Text color={theme.tertiary}>now</Text>
          {now}
        </Box>
      ),
    ),
    <Text color={theme.quaternary} wrap="truncate-end">
      {[e.issue ? "I issue" : "", e.pr || e.issue ? "P PR" : "", "o open", events.length > 1 ? "enter unfolds" : ""]
        .filter(Boolean)
        .join(" · ")}
    </Text>,
  ];
};

/** The doc under an event: the whole timeline of its issue or PR, oldest first. */
export const subjectTimelineDoc = (all: ActivityEvent[], subject: ActivityEvent, nowMs: number): DocLine[] => {
  const key = subjectKey(subject);
  const mine = all.filter((e) => subjectKey(e) === key || (subject.pr && e.pr === subject.pr)).reverse();
  const lines: DocLine[] = [
    { text: `TIMELINE OF ${subjectText(subject).toUpperCase()} · ${mine.length} EVENTS`, kind: "meta" },
  ];
  let day = "";
  for (const e of mine) {
    if (dayKey(e.at) !== day) {
      day = dayKey(e.at);
      lines.push({ text: "", kind: "blank" }, { text: dayLabel(e.at, nowMs), kind: "heading" });
    }
    const s = styleOf(e);
    lines.push({
      text: `${e.approx ? "≈" : " "}${time(e.at)}  ${s.icon}  ${s.label}${detailOf(e) ? ` — ${detailOf(e)}` : ""}`,
      kind: isProblem(e) ? "quote" : "text",
    });
  }
  return lines;
};

/** The pane for a day header: what that day held. */
export const dayHeader = (label: string, events: ActivityEvent[]): ReactElement[] => {
  const count = (kinds: EventKind[]): number => events.filter((e) => kinds.includes(e.kind)).length;
  const subjects = new Set(events.map(subjectKey)).size;
  return [
    <Text color={theme.text} bold>
      {label}
    </Text>,
    <Text color={theme.tertiary}>
      {events.length} events · {subjects} issues and PRs
    </Text>,
    <Text>
      <Text color={theme.inReview}>{count(["verified"])} verified</Text>
      <Text color={theme.quaternary}> · </Text>
      <Text color={GITHUB_COLOR.open}>{count(["pr-opened"])} PRs opened</Text>
      <Text color={theme.quaternary}> · </Text>
      <Text color={GITHUB_COLOR.merged}>{count(["merged"])} merged</Text>
    </Text>,
    <Text>
      <Text color={theme.urgent}>{events.filter(isProblem).length} problems</Text>
      <Text color={theme.quaternary}> · </Text>
      <Text color={theme.high}>{count(["sent-back", "verify-failed"])} sent back</Text>
    </Text>,
  ];
};

export const dayDoc = (events: ActivityEvent[]): DocLine[] =>
  [...events].reverse().map((e) => {
    const s = styleOf(e);
    return {
      text: `${e.approx ? "≈" : " "}${time(e.at)}  ${s.icon}  ${subjectText(e).padEnd(7)} ${s.label}${detailOf(e) ? ` — ${detailOf(e)}` : ""}`,
      kind: isProblem(e) ? ("quote" as const) : ("text" as const),
    };
  });
