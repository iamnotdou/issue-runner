import { existsSync, readFileSync } from "node:fs";
import type { Key } from "ink";
import { Box, render, Text, useApp, useInput, useWindowSize } from "ink";
import type { ReactElement } from "react";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { MAX_SESSIONS_LIMIT, maxSessionsOf, writeRepoConfig } from "../config";
import { issueCost } from "../cost";
import type { ActivityEvent } from "../events";
import { readSeen, writeSeen } from "../events";
import { exec } from "../exec";
import { ExplainOverlay, explainBodyHeight, explainLines } from "../explain/explain-overlay";
import { useExplanation } from "../explain/use-explanation";
import {
  cancelFind,
  draftToOpen,
  FINDER_WINDOW,
  findRefusal,
  lensesOf,
  openDraft,
  rejectDraft,
  SCEPTIC_WINDOW,
  startFind,
} from "../finder/finder";
import { unpushedCount } from "../git";
import type { PullRequestSummary } from "../github";
import type { SessionInfo } from "../launch";
import { approvePlan, issueFiles, releaseIssue, reverify, startIssue } from "../launch";
import {
  discardIssue,
  openPullRequest,
  pushToPullRequest,
  settleIssue,
  unsettleIssue,
  WORKTREE_KEPT,
} from "../lifecycle";
import { describeReasons, feedbackReasons, sendPrBack, trackedIssueForPr } from "../pr-review/pr-feedback";
import { mergePullRequest, planMerge, readMergeStatus } from "../pr-review/pr-merge";
import {
  cancelPrReview,
  prReviewReportFile,
  prReviewSkillInstalled,
  prReviewState,
  startPrReview,
} from "../pr-review/pr-review";
import { PrIssueLine, PrMergeLine, PrStatusCell, PrVerdictLine, prReviewSections } from "../pr-review/pr-review-view";
import type { RepoContext } from "../repo";
import { reviewEnabled, reviewView, startReview } from "../review/review";
import { ReviewLine, reviewSections } from "../review/review-view";
import {
  isPlanReady,
  isReviewOutdated,
  mergeBlocker,
  openPrBlocker,
  planBlocker,
  pushBlocker,
  releaseBlocker,
  sendBackBlocker,
} from "../rules";
import { logTail } from "../setup-stage";
import { listSkills } from "../skills";
import type { TrackedIssue } from "../state";
import { theme } from "../theme";
import { listWindows, releaseWindowSize, verifierWindowName, windowName, windowTarget } from "../tmux";
import type { ActivityFilter } from "./activity-view";
import {
  ACTIVITY_FILTERS,
  ActivityRow,
  activityGlyph,
  activityItems,
  DayRow,
  dayDoc,
  dayHeader,
  eventHeader,
  FILTER_LABEL,
  isProblem,
  passesFilter,
  styleOf,
  subjectTimelineDoc,
} from "./activity-view";
import { BranchesHeaderRow, BranchRow, branchHeader, buildBranchDoc } from "./branches-view";
import { DraftRow, DraftsHeaderRow, draftHeader, findGlyph, runLine } from "./drafts-view";
import { branchGlyph, IssueIcon, PR_STATE_COLOR, PrIcon, prIconState, terminalGlyph } from "./github-icons";
import { buildDoc, issueHeader } from "./issue-detail";
import { IssueRow, StatusBadge } from "./issue-row";
import { markdownLines } from "./markdown-lines";
import type { MouseInput, WheelEvent } from "./mouse";
import { createMouseInput } from "./mouse";
import { buildPrDoc, PrRow, prHeader } from "./pr-row";
import { paneDocHeight, paneInnerWidth, ScrollPane } from "./scroll-pane";
import { matchText, searchIssues } from "./search";
import { GROUP_LABEL, groupedRows, sortByGroup, visibleRows } from "./session-groups";
import { buildSessionDoc, SessionRow, SessionsHeaderRow, sessionHeader } from "./sessions-view";
import { SkillPicker } from "./skill-picker";
import type { PreviewRole } from "./terminal-preview";
import { TerminalPreview } from "./terminal-preview";
import { useActivity } from "./use-activity";
import { useBranchDetails, useBranches } from "./use-branches";
import { useDrafts } from "./use-drafts";
import { useIssueComments } from "./use-issue-comments";
import { useIssues } from "./use-issues";
import { useListNav } from "./use-list-nav";
import { usePanePreview } from "./use-pane-preview";
import { usePullRequests } from "./use-pull-requests";
import { useRunner } from "./use-runner";
import { useSyncedState } from "./use-synced-state";
import { useWorktrees } from "./use-worktrees";
import { buildWorktreeDoc, WorktreeRow, WorktreesHeaderRow, worktreeHeader } from "./worktrees-view";

type Tab = "issues" | "sessions" | "prs" | "branches" | "activity" | "worktrees" | "drafts";
const TAB_ORDER: Tab[] = ["issues", "sessions", "prs", "branches", "activity", "worktrees", "drafts"];
type Flash = { text: string; tone: "info" | "error" };
type Confirm = { message: string; run: () => Promise<string> };
type KeyLike = Partial<Key>;

const CHROME_ROWS = 6; // header, rule, sub-header, rule, rule, footer
/** The sessions list keeps this share of the rows when the terminal preview is open. */
const LIST_SHARE = 0.4;
const MIN_PREVIEW_ROWS = 6;
const LIST_TOP_ROW = 5; // 1-based screen row of the first list line (under header, rule, sub-header, rule)

/** Which session the preview follows: the verifier while it judges, else the fixer. */
const previewRoleOf = (issue: TrackedIssue | null, fixer: string, verifier: string): PreviewRole | null => {
  if (!issue) return null;
  if (issue.status === "verifying" && verifier === "running") return "verifier";
  if (fixer !== "none") return "fixer";
  if (verifier !== "none") return "verifier";
  return null;
};

const prListRowsFor = (previewOpen: boolean, listPart: number, listHeight: number): number =>
  previewOpen ? listPart : listHeight;

const CHUNK_KEYS: Record<string, KeyLike> = {
  "\r": { return: true },
  "\t": { tab: true },
  "\x7f": { backspace: true },
};

const readIfExists = (file: string): string | null => (existsSync(file) ? readFileSync(file, "utf8") : null);

const SETUP_LOG_LINES = 30;

/** The end of setup.log while setup runs or after it failed; otherwise nothing to show. */
const setupLogOf = (issue: TrackedIssue, info: SessionInfo | undefined, log: string | null): string | null => {
  if (log === null) return null;
  const failed = issue.status === "blocked" && (issue.note ?? "").startsWith("setup failed");
  if (!info?.setup && !failed) return null;
  return logTail(log, SETUP_LOG_LINES) || "(no output yet)";
};

const Rule = ({ width }: { width: number }): ReactElement => (
  <Text color={theme.border}>{"─".repeat(Math.max(0, width))}</Text>
);

const KeyHint = ({ k, label }: { k: string; label: string }): ReactElement => (
  <Text>
    <Text color={theme.secondary}>{k}</Text>
    <Text color={theme.tertiary}> {label}</Text>
  </Text>
);

type TabLabelProps = { label: string; count: number; active: boolean; k: string; icon: ReactElement };

const TabLabel = ({ label, count, active, k, icon }: TabLabelProps): ReactElement => (
  <Text>
    <Text color={theme.quaternary}>{k} </Text>
    {icon}
    <Text> </Text>
    <Text color={active ? theme.text : theme.tertiary} bold={active}>
      {label}
    </Text>
    <Text color={active ? theme.accentBright : theme.quaternary}> {count}</Text>
  </Text>
);

const App = ({ repo, mouse }: { repo: RepoContext; mouse: MouseInput }): ReactElement => {
  const { exit, suspendTerminal } = useApp();
  const { columns, rows } = useWindowSize();
  const { issues, loading, error, refresh } = useIssues(repo);
  const { state, sessions, stats, reload, refreshPrs } = useRunner(repo);
  const skills = useMemo(() => listSkills(repo), [repo]);
  const now = Date.now();

  const [tab, setTab, tabRef] = useSyncedState<Tab>("issues");
  const [nav, dispatch, navRef] = useListNav();
  const [snav, sdispatch] = useListNav();
  const [pnav, pdispatch] = useListNav();
  const [bnav, bdispatch, bnavRef] = useListNav();
  const [wnav, wdispatch] = useListNav();
  const [dnav, ddispatch] = useListNav();
  const [showDecidedDrafts, setShowDecidedDrafts] = useState(false);
  const [showRemoteBranches, setShowRemoteBranches, showRemoteBranchesRef] = useSyncedState(true);
  const [branchQuery, setBranchQuery] = useState("");
  const [anav, adispatch, anavRef] = useListNav();
  const [activityFilter, setActivityFilter, activityFilterRef] = useSyncedState<ActivityFilter>("all");
  const [activityQuery, setActivityQuery] = useState("");
  const [expandedActivity, setExpandedActivity] = useState<ReadonlySet<string>>(new Set());
  // Seen: `lastSeen` is when you last left the Activity tab (the count on its label);
  // `seenAtOpen` is what it was when you opened it (the dots on new rows).
  const [lastSeen, setLastSeen] = useState<string | null>(() => readSeen(repo));
  const [seenAtOpen, setSeenAtOpen] = useState<string | null>(null);
  const [showMergedPrs, setShowMergedPrs, showMergedPrsRef] = useSyncedState(true);
  const {
    pullRequests,
    loading: prsLoading,
    error: prsError,
    refreshing: prsRefreshing,
    updatedAt: prsUpdatedAt,
    refresh: refreshPullRequestList,
  } = usePullRequests(repo);
  const [query, setQuery] = useState("");
  const [filtering, setFiltering, filteringRef] = useSyncedState(false);
  const [picking, setPicking, pickingRef] = useSyncedState<number[] | null>(null);
  const [skillCursor, setSkillCursor, skillCursorRef] = useSyncedState(0);
  const [confirm, setConfirm, confirmRef] = useSyncedState<Confirm | null>(null);
  const [busy, setBusy, busyRef] = useSyncedState(false);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [showDetail, setShowDetail, showDetailRef] = useSyncedState(true);
  const [showSettled, setShowSettled, showSettledRef] = useSyncedState(false);
  const [detailScroll, setDetailScroll] = useSyncedState(0);
  const [focusIssue, setFocusIssue] = useState<number | null>(null);
  // Jumps between tabs: the issue row / PR row to put the cursor on once it is listed.
  const [focusIssueRow, setFocusIssueRow] = useState<number | null>(null);
  const [focusPrRow, setFocusPrRow] = useState<number | null>(null);
  // Turkish explanation overlay (src/explain): which issue, and how far down.
  const [explainFor, setExplainFor, explainForRef] = useSyncedState<number | null>(null);
  const [explainScroll, setExplainScroll] = useSyncedState(0);
  const [showPreview, setShowPreview, showPreviewRef] = useSyncedState(true);
  const [previewScroll, setPreviewScroll] = useSyncedState(0);
  const initialSlots = useMemo(() => maxSessionsOf(repo.home), [repo]);
  const [slots, setSlots, slotsRef] = useSyncedState(initialSlots);

  const listHeight = Math.max(3, rows - CHROME_ROWS);
  const split = showDetail && columns >= 90;
  const detailWidth = split ? Math.max(40, Math.floor(columns * 0.45)) : 0;
  const listWidth = columns - detailWidth;

  // ── Issues tab ─────────────────────────────────────────────────────────
  const results = useMemo(() => searchIssues(issues, query), [issues, query]);
  const visible = useMemo(() => results.map((r) => r.issue), [results]);
  const matchOf = useMemo(() => new Map(results.map((r) => [r.issue.number, r.match])), [results]);
  const hovered = visible[nav.cursor] ?? null;
  const hoveredTracked = hovered ? state.issues[String(hovered.number)] : undefined;
  const { comments, loading: commentsLoading } = useIssueComments(
    repo,
    split && tab === "issues" && hovered ? hovered.number : null,
  );

  // ── Sessions tab ───────────────────────────────────────────────────────
  const allTracked = useMemo(() => Object.values(state.issues).sort((a, b) => b.number - a.number), [state]);
  const settledCount = allTracked.filter((t) => t.settledAt).length;
  // In sections (running, waiting, needs you, merged …): keys and the wheel move through this order.
  const sessionList = useMemo(
    () => sortByGroup(allTracked.filter((t) => showSettled || !t.settledAt)),
    [allTracked, showSettled],
  );
  const sessionListRows = useMemo(() => groupedRows(sessionList), [sessionList]);
  const current: TrackedIssue | null = sessionList[snav.cursor] ?? null;
  // Blind PR review (src/review): read per render of the hovered session; files are small.
  const review = useMemo(
    () => (current ? reviewView(repo, current.number) : null),
    // `sessions` ticks every 2 s, which is when review files change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [repo, current, sessions],
  );
  const fixingCount = allTracked.filter((t) => t.status === "fixing" && !t.settledAt).length;
  const waitingCount = allTracked.filter((t) => t.status === "queued" && t.pendingSkill && !t.settledAt).length;

  // Terminal preview under the list: the hovered session's live tmux screen.
  const previewOpen = showPreview && listHeight >= MIN_PREVIEW_ROWS * 2;
  const listPart = previewOpen ? Math.max(4, Math.floor(listHeight * LIST_SHARE)) : listHeight;
  const sessionRows = listPart - 1; // the column header takes one
  const previewRows = previewOpen ? listHeight - listPart - 2 : 0; // a rule and the title row
  const previewWidth = Math.max(10, listWidth - 2);
  const currentInfo = current ? sessions[String(current.number)] : undefined;
  const previewRole = previewRoleOf(current, currentInfo?.fixer ?? "none", currentInfo?.verifier ?? "none");
  const sessionPreviewWindow =
    current && previewRole
      ? previewRole === "fixer"
        ? windowName(current.number)
        : verifierWindowName(current.number)
      : null;

  /** Show one issue on the Issues tab (clearing a filter that hides it), or its page when it isn't open. */
  const goToIssue = (n: number): void => {
    if (!issues.some((i) => i.number === n)) {
      const url = `https://github.com/${repo.slug}/issues/${n}`;
      void exec(["open", url]);
      setFlash({ text: `#${n} isn't an open issue — opened it in the browser`, tone: "info" });
      return;
    }
    setQuery("");
    setFiltering(false);
    setTab("issues");
    setFocusIssueRow(n);
  };

  /** Show one PR on the PRs tab (merged ones included). */
  const goToPr = (n: number, url?: string): void => {
    const pr = pullRequests.find((p) => p.number === n);
    if (!pr) {
      void exec(["open", url ?? `https://github.com/${repo.slug}/pull/${n}`]);
      setFlash({ text: `PR #${n} isn't in the list — opened it in the browser`, tone: "info" });
      return;
    }
    if (pr.state !== "OPEN") setShowMergedPrs(true);
    setTab("prs");
    setFocusPrRow(n);
  };

  /** Show one issue's session: Sessions tab, cursor on its row. */
  const goToSession = (n: number): void => {
    setTab("sessions");
    setFocusIssue(n);
  };
  useEffect(() => {
    if (focusIssue === null) return;
    const index = sessionList.findIndex((t) => t.number === focusIssue);
    if (index < 0) return;
    sdispatch({ type: "move", to: index, count: sessionList.length, height: sessionRows });
    setFocusIssue(null);
  }, [focusIssue, sessionList, sdispatch, sessionRows]);

  // ── PRs tab: every open PR on GitHub ───────────────────────────────────
  const openPrCount = useMemo(() => pullRequests.filter((pr) => pr.state === "OPEN").length, [pullRequests]);
  const prList = useMemo(
    () => (showMergedPrs ? pullRequests : pullRequests.filter((pr) => pr.state === "OPEN")),
    [pullRequests, showMergedPrs],
  );
  const hoveredPr = prList[pnav.cursor] ?? null;
  useEffect(() => {
    if (focusPrRow === null) return;
    const index = prList.findIndex((p) => p.number === focusPrRow);
    if (index < 0) return;
    pdispatch({
      type: "move",
      to: index,
      count: prList.length,
      height: prListRowsFor(previewOpen, listPart, listHeight),
    });
    setFocusPrRow(null);
  }, [focusPrRow, prList, pdispatch, previewOpen, listPart, listHeight]);
  useEffect(() => {
    if (focusIssueRow === null) return;
    const index = visible.findIndex((i) => i.number === focusIssueRow);
    if (index < 0) return;
    dispatch({ type: "move", to: index, count: visible.length, height: listHeight });
    setFocusIssueRow(null);
  }, [focusIssueRow, visible, dispatch, listHeight]);
  const hoveredPrIssue = useMemo(
    () => (hoveredPr ? trackedIssueForPr(repo, hoveredPr) : null),
    // `state` changes when the issue moves on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [repo, hoveredPr, state],
  );
  // New local commits of the hovered PR's issue that the PR doesn't have yet.
  const [hoveredUnpushed, setHoveredUnpushed] = useState<number | null>(null);
  useEffect(() => {
    setHoveredUnpushed(null);
    if (!hoveredPrIssue || hoveredPr?.state !== "OPEN") return;
    let alive = true;
    void unpushedCount(repo, hoveredPrIssue.branch).then((n) => alive && setHoveredUnpushed(n));
    return () => {
      alive = false;
    };
  }, [repo, hoveredPrIssue, hoveredPr, sessions]);
  // AI review per PR (src/pr-review): read from its files; `sessions` ticks every 2 s.
  const prReviews = useMemo(
    () => new Map(prList.map((pr) => [pr.number, prReviewState(repo, pr.number)])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [repo, prList, sessions],
  );
  const hoveredPrReview = hoveredPr ? (prReviews.get(hoveredPr.number) ?? null) : null;
  const hoveredPrOutdated = !!hoveredPr && isReviewOutdated(hoveredPr, hoveredPrReview);
  const prMerges = useMemo(
    () => new Map(prList.map((pr) => [pr.number, readMergeStatus(repo, pr.number)])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [repo, prList, sessions],
  );
  const hoveredPrMerge = hoveredPr ? (prMerges.get(hoveredPr.number) ?? null) : null;
  const prListRows = prListRowsFor(previewOpen, listPart, listHeight);

  // ── Branches tab: local + origin branches, read-only ───────────────────
  const {
    data: branches,
    loading: branchesLoading,
    error: branchesError,
    refresh: refreshBranches,
  } = useBranches(repo);
  const branchRows = listHeight - 1; // the column header takes one
  const branchResults = useMemo(() => {
    const shown = showRemoteBranches ? branches : branches.filter((b) => b.local);
    if (!branchQuery.trim()) return shown.map((b) => ({ b, ranges: [] as { start: number; end: number }[], score: 0 }));
    return shown
      .map((b, i) => ({ b, i, m: matchText([b.name, b.author, b.subject], branchQuery) }))
      .filter((x) => x.m !== null)
      .sort((x, y) => (y.m?.score ?? 0) - (x.m?.score ?? 0) || x.i - y.i)
      .map((x) => ({ b: x.b, ranges: x.m?.ranges ?? [], score: x.m?.score ?? 0 }));
  }, [branches, showRemoteBranches, branchQuery]);
  const hoveredBranch = branchResults[bnav.cursor]?.b ?? null;
  // A branch's PR: the open one, else the newest merged one in the list.
  const prByBranch = useMemo(() => {
    const m = new Map<string, PullRequestSummary>();
    for (const pr of pullRequests) if (!m.has(pr.headRefName) || pr.state === "OPEN") m.set(pr.headRefName, pr);
    return m;
  }, [pullRequests]);
  const issueByBranch = useMemo(() => new Map(Object.values(state.issues).map((t) => [t.branch, t])), [state]);
  const { details: branchDetail, loading: branchDetailLoading } = useBranchDetails(
    repo,
    split && tab === "branches" ? hoveredBranch : null,
  );

  // ── Worktrees tab: every git worktree of the repo, read-only ─────────────
  const {
    data: worktrees,
    loading: worktreesLoading,
    error: worktreesError,
    refresh: refreshWorktrees,
  } = useWorktrees(repo);
  const worktreeRows = listHeight - 1; // the column header takes one
  const hoveredWorktree = worktrees[wnav.cursor] ?? null;
  const issueOfWorktree = (w: { owner: { kind: string; number?: number } }): TrackedIssue | null =>
    w.owner.kind === "issue" && w.owner.number !== undefined ? (state.issues[String(w.owner.number)] ?? null) : null;

  // ── Drafts tab: what `issues find` left to judge ─────────────────────────
  const { list: draftsList, refresh: refreshDrafts } = useDrafts(repo);
  const findRun = draftsList?.run ?? null;
  const pendingDraftCount = (draftsList?.drafts ?? []).filter((d) => d.status === "pending").length;
  const drafts = useMemo(
    () => (draftsList?.drafts ?? []).filter((d) => showDecidedDrafts || d.status === "pending"),
    [draftsList, showDecidedDrafts],
  );
  const draftRows = listHeight - 1; // the column header takes one
  const hoveredDraft = drafts[Math.min(dnav.cursor, Math.max(0, drafts.length - 1))] ?? null;

  // ── Activity tab: what happened, newest first ──────────────────────────
  const { data: activity, loading: activityLoading, refresh: refreshActivity } = useActivity(repo);
  const titleOfEvent = useCallback(
    (e: ActivityEvent): string | null =>
      e.issue
        ? (state.issues[String(e.issue)]?.title ?? issues.find((i) => i.number === e.issue)?.title ?? null)
        : e.pr
          ? (pullRequests.find((p) => p.number === e.pr)?.title ?? null)
          : null,
    [state, issues, pullRequests],
  );
  const activityShown = useMemo(() => {
    const q = activityQuery.trim();
    return activity.filter(
      (e) =>
        passesFilter(e, activityFilter) &&
        (!q ||
          matchText(
            [
              `${e.issue ? `#${e.issue}` : ""} ${e.pr ? `#${e.pr}` : ""}`,
              styleOf(e).label,
              e.text,
              titleOfEvent(e) ?? "",
            ],
            q,
          ) !== null),
    );
  }, [activity, activityFilter, activityQuery, titleOfEvent]);
  const activityRows = activityItems(activityShown, expandedActivity, now);
  const hoveredActivity = activityRows[anav.cursor] ?? null;
  const isNewEvent = (e: ActivityEvent): boolean => seenAtOpen !== null && Date.parse(e.at) > Date.parse(seenAtOpen);
  const unseen = tab === "activity" || !lastSeen ? [] : activity.filter((e) => Date.parse(e.at) > Date.parse(lastSeen));
  const unseenProblem = unseen.some(isProblem);
  // Opening the tab: remember what was seen before (for the dots), then mark all seen.
  // Leaving it: mark seen again, so what arrived while you watched isn't counted.
  const markSeen = useCallback((): void => {
    const at = new Date().toISOString();
    writeSeen(repo, at);
    setLastSeen(at);
  }, [repo]);
  const prevTab = useRef<Tab>(tab);
  useEffect(() => {
    if (tab === "activity" && prevTab.current !== "activity") {
      setSeenAtOpen(readSeen(repo));
      markSeen();
    } else if (tab !== "activity" && prevTab.current === "activity") markSeen();
    prevTab.current = tab;
  }, [tab, repo, markSeen]);
  /** The issue or PR an activity row is about, as it is now. */
  const nowOfEvent = (e: ActivityEvent): ReactElement | null => {
    const tracked = e.issue ? state.issues[String(e.issue)] : undefined;
    const pr = e.pr
      ? pullRequests.find((p) => p.number === e.pr)
      : tracked?.pr
        ? pullRequests.find((p) => p.number === tracked.pr?.number)
        : undefined;
    if (!tracked && !pr) return e.issue ? <Text color={theme.tertiary}>no longer tracked</Text> : null;
    return (
      <Text>
        {tracked && <StatusBadge status={tracked.status} note={tracked.note} />}
        {tracked?.settledAt && <Text color={theme.tertiary}> · settled</Text>}
        {pr && (
          <Text>
            {tracked ? "  " : ""}
            <PrIcon state={prIconState(pr)} />
            <Text color={PR_STATE_COLOR[prIconState(pr)]}>
              {" "}
              PR #{pr.number} {prIconState(pr)}
            </Text>
          </Text>
        )}
      </Text>
    );
  };

  // One terminal preview, following the tab: the hovered session, or the hovered PR's AI review.
  const previewWindow = !previewOpen
    ? null
    : tab === "sessions"
      ? sessionPreviewWindow
      : tab === "prs" && hoveredPrReview
        ? hoveredPrReview.window
        : null;
  const preview = usePanePreview({
    session: repo.tmuxSession,
    window: previewWindow,
    width: previewWidth,
    height: previewRows,
    scrollBack: previewScroll,
  });
  useEffect(() => setPreviewScroll(0), [previewWindow, setPreviewScroll]);

  // ── Right pane: whatever the cursor is on, per tab ─────────────────────
  const paneWidth = paneInnerWidth(detailWidth);
  const paneKey =
    tab === "issues"
      ? `i${hovered?.number}`
      : tab === "prs"
        ? `p${hoveredPr?.number}`
        : tab === "branches"
          ? `b${hoveredBranch?.name}`
          : tab === "worktrees"
            ? `w${hoveredWorktree?.path}`
            : tab === "drafts"
              ? `d${hoveredDraft?.id}`
              : tab === "activity"
                ? `a${hoveredActivity?.key}`
                : `s${current?.number}`;
  const pane = useMemo((): { header: ReactElement[]; doc: ReturnType<typeof buildDoc> } | null => {
    if (!split) return null;
    if (tab === "prs") {
      if (!hoveredPr) return null;
      return {
        header: prHeader({
          pr: hoveredPr,
          width: detailWidth,
          now,
          extra: [
            ...(hoveredPrReview ? [<PrVerdictLine state={hoveredPrReview} outdated={hoveredPrOutdated} />] : []),
            ...(hoveredPrIssue && hoveredPr.state === "OPEN"
              ? [<PrIssueLine issue={hoveredPrIssue} unpushed={hoveredUnpushed} />]
              : !hoveredPrIssue && hoveredPr.closesIssues.length > 0
                ? [
                    <Text wrap="truncate-end">
                      <IssueIcon />
                      <Text color={theme.tertiary}> closes </Text>
                      <Text color={theme.secondary}>{hoveredPr.closesIssues.map((n) => `#${n}`).join(" ")}</Text>
                      <Text color={theme.quaternary}> · I goes to the issue</Text>
                    </Text>,
                  ]
                : []),
            ...(hoveredPrMerge || hoveredPr.autoMergeRequest
              ? [<PrMergeLine merge={hoveredPrMerge} autoMerge={!!hoveredPr.autoMergeRequest} />]
              : []),
          ],
        }),
        doc: buildPrDoc(hoveredPr, paneWidth, prReviewSections(hoveredPrReview)),
      };
    }
    if (tab === "activity") {
      if (!hoveredActivity) return null;
      if (hoveredActivity.type === "day") {
        return {
          header: dayHeader(hoveredActivity.label, hoveredActivity.events),
          doc: dayDoc(hoveredActivity.events),
        };
      }
      const first = hoveredActivity.events[0];
      if (!first) return null;
      return {
        header: eventHeader({
          events: hoveredActivity.events,
          title: titleOfEvent(first),
          now: nowOfEvent(first),
          width: detailWidth,
          nowMs: now,
        }),
        doc: subjectTimelineDoc(activity, first, now),
      };
    }
    if (tab === "drafts") {
      if (!hoveredDraft) return null;
      let markdown = "";
      try {
        markdown = readFileSync(hoveredDraft.file, "utf8");
      } catch {
        markdown = "_The draft's file is gone._";
      }
      return { header: draftHeader(hoveredDraft, detailWidth, now), doc: markdownLines(markdown, paneWidth) };
    }
    if (tab === "worktrees") {
      if (!hoveredWorktree) return null;
      return {
        header: worktreeHeader({
          w: hoveredWorktree,
          issue: issueOfWorktree(hoveredWorktree),
          base: repo.defaultBranch,
          width: detailWidth,
          now,
        }),
        doc: buildWorktreeDoc(hoveredWorktree, paneWidth),
      };
    }
    if (tab === "branches") {
      if (!hoveredBranch) return null;
      return {
        header: branchHeader({
          b: hoveredBranch,
          pr: prByBranch.get(hoveredBranch.name) ?? null,
          issue: issueByBranch.get(hoveredBranch.name) ?? null,
          base: repo.defaultBranch,
          width: detailWidth,
          now,
        }),
        doc: buildBranchDoc(branchDetail, branchDetailLoading, hoveredBranch, paneWidth),
      };
    }
    if (tab === "issues") {
      if (!hovered) return null;
      const report = hoveredTracked ? readIfExists(issueFiles(repo, hovered.number).report) : null;
      return {
        header: issueHeader({
          issue: hovered,
          tracked: hoveredTracked,
          liveness: sessions[String(hovered.number)]?.fixer,
          width: detailWidth,
          now,
        }),
        doc: buildDoc({ issue: hovered, report, comments, commentsLoading, width: paneWidth }),
      };
    }
    if (!current) return null;
    const f = issueFiles(repo, current.number);
    return {
      header: sessionHeader({
        issue: current,
        info: sessions[String(current.number)],
        stat: stats[String(current.number)],
        cost: issueCost(repo, current),
        width: detailWidth,
        reviewLine: review ? <ReviewLine view={review} /> : null,
      }),
      doc: buildSessionDoc({
        setupLog: setupLogOf(current, sessions[String(current.number)], readIfExists(f.setupLog)),
        reviewSections: reviewSections(review),
        verifyReport: readIfExists(f.verifyReport),
        report: readIfExists(f.report),
        body: issues.find((i) => i.number === current.number)?.body ?? null,
        width: paneWidth,
      }),
    };
    // `now` is left out on purpose: the pane needn't re-render every tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    split,
    tab,
    hovered,
    hoveredTracked,
    current,
    sessions,
    stats,
    comments,
    commentsLoading,
    detailWidth,
    paneWidth,
    issues,
    repo,
    review,
    hoveredPr,
    hoveredPrReview,
    hoveredPrOutdated,
    hoveredPrMerge,
    hoveredPrIssue,
    hoveredUnpushed,
    hoveredBranch,
    hoveredWorktree,
    hoveredDraft,
    branchDetail,
    branchDetailLoading,
    prByBranch,
    issueByBranch,
    hoveredActivity?.key,
    activity,
    activityRows.length,
  ]);
  useEffect(() => setDetailScroll(0), [paneKey, setDetailScroll]);
  const maxDetailScroll = pane ? Math.max(0, pane.doc.length - paneDocHeight(pane.header.length, listHeight)) : 0;

  const explain = useExplanation(repo, explainFor);
  const explainTitle =
    explainFor === null
      ? ""
      : (state.issues[String(explainFor)]?.title ?? issues.find((i) => i.number === explainFor)?.title ?? "");
  const explainHeight = listHeight + 2;
  const maxExplainScroll = Math.max(0, explainLines(explain, columns).length - explainBodyHeight(explainHeight));
  const openExplain = (n: number | undefined): void => {
    if (n === undefined) return;
    setExplainFor(n);
    setExplainScroll(0);
  };

  // ── Actions ────────────────────────────────────────────────────────────
  // Actions run one at a time, in order. One started while another is still
  // going waits its turn instead of being dropped.
  const actionQueue = useRef<Promise<void>>(Promise.resolve());
  const pendingActions = useRef(0);
  const runAction = (label: string, fn: () => Promise<string>): Promise<void> => {
    pendingActions.current += 1;
    setBusy(true);
    setFlash({ text: pendingActions.current > 1 ? `${label} — after the current action…` : `${label}…`, tone: "info" });
    const next = actionQueue.current.then(async () => {
      setFlash({ text: `${label}…`, tone: "info" });
      try {
        const done = await fn();
        setFlash({ text: done, tone: "info" });
      } catch (e: unknown) {
        setFlash({ text: e instanceof Error ? e.message : String(e), tone: "error" });
      } finally {
        pendingActions.current -= 1;
        if (pendingActions.current === 0) setBusy(false);
        reload();
      }
    });
    actionQueue.current = next;
    return next;
  };

  const ask = (message: string, run: () => Promise<string>): void => setConfirm({ message, run });

  const launch = async (numbers: number[], skillIndex: number): Promise<void> => {
    const skill = skills[skillIndex];
    if (!skill) return;
    setPicking(null);
    dispatch({ type: "clear" });
    setTab("sessions");
    await runAction(`Starting ${numbers.map((n) => `#${n}`).join(" ")} with ${skill.name}`, async () => {
      const results: string[] = [];
      let focused = false;
      for (const n of numbers) {
        try {
          const r = await startIssue(repo, n, skill);
          if (!focused) {
            // Put the cursor on the first issue that has a session to jump into.
            goToSession(n);
            focused = true;
          }
          results.push(`#${n} ${r.outcome === "waiting" ? "waiting for a slot" : r.outcome}`);
        } catch (e: unknown) {
          results.push(`#${n} failed: ${e instanceof Error ? e.message : String(e)}`);
        }
        reload();
      }
      return `${results.join(" · ")} — enter jumps into the selected session`;
    });
  };

  const attach = async (
    issue: TrackedIssue,
    role: "fixer" | "verifier" | "reviewer",
    window?: string,
  ): Promise<void> => {
    const name = window ?? (role === "fixer" ? windowName(issue.number) : verifierWindowName(issue.number));
    await attachWindow(
      name,
      `#${issue.number} ${role}`,
      `#${issue.number} has no ${role} session — R starts the fixer`,
    );
  };

  /** Jumps into any tmux window of this repo's session. */
  const attachWindow = async (name: string, label: string, missing: string): Promise<void> => {
    if (!(await listWindows(repo.tmuxSession)).has(name)) {
      setFlash({ text: missing, tone: "error" });
      return;
    }
    const target = windowTarget(repo.tmuxSession, name);
    // The preview pinned it to its own size: let it take this terminal's again.
    await releaseWindowSize(repo.tmuxSession, name);
    if (process.env.TMUX) {
      // Already inside tmux: switch this client over; come back with ctrl-b L.
      await exec(["tmux", "switch-client", "-t", target]);
      setFlash({ text: `Switched to ${label} — ctrl-b L comes back here`, tone: "info" });
      return;
    }
    await suspendTerminal(async () => {
      mouse.pause();
      try {
        await Bun.spawn(["tmux", "attach-session", "-t", target], { stdio: ["inherit", "inherit", "inherit"] }).exited;
      } finally {
        mouse.resume();
      }
    });
    reload();
  };

  /** `p` on an issue whose PR is open: push its new commits there (asks first). */
  const askPushToPr = (n: number): void => {
    const issue = state.issues[String(n)];
    if (!issue?.pr) return;
    const prNumber = issue.pr.number;
    void unpushedCount(repo, issue.branch).then((ahead) => {
      const refusal = pushBlocker(issue, ahead);
      if (refusal) {
        setFlash({ text: refusal.reason, tone: refusal.code === "nothing-to-push" ? "info" : "error" });
        return;
      }
      const unverified = issue.status !== "verified" ? " (not verified)" : "";
      ask(
        `Push ${ahead ?? "the"} new commit${ahead === 1 ? "" : "s"} of #${n}${unverified} to PR #${prNumber}?`,
        async () => {
          setFlash({ text: `Pushing ${issue.branch} — the repo's pre-push hook may take a while…`, tone: "info" });
          const done = await pushToPullRequest(repo, n);
          refreshPullRequestList();
          return done;
        },
      );
    });
  };

  const sessionAction = (input: string, key: KeyLike): void => {
    const issue = current;
    if (!issue) return;
    const n = issue.number;
    if (key.return) void attach(issue, "fixer");
    else if (input === "w") void attach(issue, "verifier");
    else if (input === "p") {
      if (issue.pr?.state === "OPEN") {
        askPushToPr(n);
        return;
      }
      const refusal = openPrBlocker(issue);
      if (refusal) {
        const merged = refusal.code === "merged";
        setFlash({ text: `${refusal.reason}${merged ? " — s settles it" : ""}`, tone: merged ? "info" : "error" });
        return;
      }
      const kind = issue.status === "verified" ? "a PR" : "a draft PR (not verified yet)";
      ask(`Push ${issue.branch} and open ${kind} into ${repo.defaultBranch}?`, async () => {
        setFlash({ text: `Pushing ${issue.branch} — the repo's pre-push hook may take a while…`, tone: "info" });
        const url = await openPullRequest(repo, n);
        return `Opened ${url}`;
      });
    } else if (input === "b" && reviewEnabled(repo)) {
      if (review && review.record.phase !== "done" && review.live) {
        void attach(issue, "reviewer", review.window);
        return;
      }
      if (issue.pr?.state !== "OPEN") {
        setFlash({ text: `#${n} has no open PR — p opens one, then b reviews it`, tone: "error" });
        return;
      }
      ask(
        `Blind review of PR #${issue.pr.number}? A new session reads the PR without the issue, then compares${review ? " (replaces the last review)" : ""}.`,
        async () => {
          const r = await startReview(repo, n);
          return `Reviewing PR #${r.pr} blind — b jumps in; the issue is handed over once its blind review is written`;
        },
      );
    } else if (input === "o") {
      const url = issue.pr?.url ?? issue.url;
      void exec(["open", url]);
      setFlash({ text: `Opened ${url}`, tone: "info" });
    } else if (input === "v") {
      void runAction(`Starting a verifier for #${n}`, async () => {
        await reverify(repo, n);
        return `Verifier started for #${n} — w jumps into it`;
      });
    } else if (input === "A") {
      const refusal = planBlocker(issue);
      if (refusal) {
        setFlash({ text: refusal.reason, tone: "error" });
        return;
      }
      void runAction(`Approving #${n}'s plan`, async () => {
        const r = await approvePlan(repo, n);
        return `#${n}: plan approved — the fixer ${r.outcome === "waiting" ? "waits for a free slot" : "started with it"}`;
      });
    } else if (input === "l") {
      const refusal = releaseBlocker(issue);
      if (refusal) {
        setFlash({ text: refusal.reason, tone: refusal.code === "not-parked" ? "info" : "error" });
        return;
      }
      void runAction(`Releasing #${n}`, async () => `#${n} released — ${await releaseIssue(repo, n)}`);
    } else if (input === "R") {
      const skill = skills.find((s) => s.name === (issue.skill ?? issue.pendingSkill ?? "fix"));
      if (!skill) return;
      void runAction(`Starting the fixer for #${n}`, async () => {
        const r = await startIssue(repo, n, skill);
        return `#${n} ${r.outcome}`;
      });
    } else if (input === "s") {
      if (issue.settledAt) {
        unsettleIssue(repo, n);
        reload();
        setFlash({ text: `#${n} is back in the list`, tone: "info" });
      } else {
        void runAction(`Settling #${n}`, async () => {
          const r = await settleIssue(repo, n);
          return `#${n} settled${r.kept ? ` — worktree kept (${WORKTREE_KEPT[r.kept]})` : " — worktree removed"} · h shows settled`;
        });
      }
    } else if (input === "d") {
      ask(`Discard #${n}? Stops its sessions, deletes the worktree and local branch (GitHub untouched).`, async () => {
        await discardIssue(repo, n);
        return `#${n} discarded — its reports are kept in archive/discarded`;
      });
    } else if (input === "+" || input === "=" || input === "-") {
      const next = Math.max(1, Math.min(MAX_SESSIONS_LIMIT, slotsRef.current + (input === "-" ? -1 : 1)));
      if (next === slotsRef.current) return;
      setSlots(next);
      writeRepoConfig(repo.home, { maxSessions: next });
      setFlash({
        text:
          input === "-"
            ? `Up to ${next} fixers at once — running ones finish, no new ones start past that`
            : `Up to ${next} fixers at once — waiting issues start within a few seconds`,
        tone: "info",
      });
    } else if (input === "t") {
      setShowPreview(!showPreviewRef.current);
    } else if (input === "h") {
      setShowSettled(!showSettledRef.current);
      sdispatch({ type: "reset" });
    }
  };

  /** The issue / PR linked to what the cursor is on: by issue-runner's branch, else GitHub's `Fixes #n`. */
  const linkedIssueOf = (pr: PullRequestSummary): number | null =>
    trackedIssueForPr(repo, pr)?.number ?? pr.closesIssues[0] ?? null;
  const linkedPrOf = (n: number): { number: number; url?: string } | null => {
    const tracked = state.issues[String(n)]?.pr;
    if (tracked) return { number: tracked.number, url: tracked.url };
    const pr = pullRequests.find((p) => p.closesIssues.includes(n));
    return pr ? { number: pr.number, url: pr.url } : null;
  };

  /** `I` goes to the issue of the PR under the cursor; `P` to the PR of the issue under it. */
  const jumpLinked = (to: "I" | "P"): void => {
    const t = tabRef.current;
    if (t === "activity") {
      const e = hoveredActivity?.type === "row" ? hoveredActivity.events[0] : undefined;
      if (!e) return;
      if (to === "I") {
        if (e.issue) goToIssue(e.issue);
        else {
          const pr = pullRequests.find((p) => p.number === e.pr);
          const n = pr ? linkedIssueOf(pr) : null;
          if (n !== null) goToIssue(n);
          else setFlash({ text: `PR #${e.pr} isn't linked to an issue`, tone: "info" });
        }
      } else if (e.pr) goToPr(e.pr);
      else if (e.issue) {
        const pr = linkedPrOf(e.issue);
        if (pr) goToPr(pr.number, pr.url);
        else setFlash({ text: `#${e.issue} has no pull request`, tone: "info" });
      }
      return;
    }
    if (t === "drafts") {
      const n = hoveredDraft?.issue?.number;
      if (to === "I" && n) goToIssue(n);
      else setFlash({ text: "A draft has no issue or pull request until it is opened", tone: "info" });
      return;
    }
    if (t === "worktrees") {
      const w = hoveredWorktree;
      if (!w) return;
      const pr = w.owner.kind === "pr-review" ? w.owner.number : undefined;
      const issue = w.owner.kind === "issue" ? w.owner.number : undefined;
      if (to === "I") {
        if (issue !== undefined) goToIssue(issue);
        else setFlash({ text: `${w.name} isn't an issue's worktree`, tone: "info" });
      } else if (pr !== undefined) goToPr(pr);
      else if (issue !== undefined) {
        const linked = linkedPrOf(issue);
        if (linked) goToPr(linked.number, linked.url);
        else setFlash({ text: `#${issue} has no pull request`, tone: "info" });
      } else setFlash({ text: `${w.name} has no pull request`, tone: "info" });
      return;
    }
    if (t === "branches") {
      if (!hoveredBranch) return;
      if (to === "I") {
        const issue = issueByBranch.get(hoveredBranch.name);
        if (issue) goToIssue(issue.number);
        else setFlash({ text: `${hoveredBranch.name} isn't an issue-runner branch`, tone: "info" });
      } else {
        const pr = prByBranch.get(hoveredBranch.name);
        if (pr) goToPr(pr.number, pr.url);
        else setFlash({ text: `${hoveredBranch.name} has no pull request in the list`, tone: "info" });
      }
      return;
    }
    if (to === "I") {
      if (t === "prs") {
        if (!hoveredPr) return;
        const n = linkedIssueOf(hoveredPr);
        if (n === null) setFlash({ text: `PR #${hoveredPr.number} isn't linked to an issue`, tone: "info" });
        else goToIssue(n);
      } else if (t === "sessions" && current) goToIssue(current.number);
      return;
    }
    const n = t === "issues" ? hovered?.number : t === "sessions" ? current?.number : undefined;
    if (n === undefined) return;
    const pr = linkedPrOf(n);
    if (!pr) setFlash({ text: `#${n} has no pull request yet`, tone: "info" });
    else goToPr(pr.number, pr.url);
  };

  // ── Input ──────────────────────────────────────────────────────────────
  const issueIds = visible.map((i) => i.number);
  const sessionIds = sessionList.map((t) => t.number);

  const handleKey = (input: string, key: KeyLike): void => {
    const pendingConfirm = confirmRef.current;
    if (pendingConfirm) {
      setConfirm(null);
      if (input === "y" || input === "Y") void runAction("Working", pendingConfirm.run);
      else setFlash({ text: "Cancelled", tone: "info" });
      return;
    }
    if (explainForRef.current !== null) {
      const scrollBy = (d: number): void => setExplainScroll((v) => Math.max(0, Math.min(maxExplainScroll, v + d)));
      if (key.escape || input === "q" || input === "e") setExplainFor(null);
      else if (key.upArrow || input === "k") scrollBy(-1);
      else if (key.downArrow || input === "j" || input === " ")
        scrollBy(input === " " ? explainBodyHeight(explainHeight) - 1 : 1);
      else if (key.pageUp) scrollBy(-(explainBodyHeight(explainHeight) - 1));
      else if (key.pageDown) scrollBy(explainBodyHeight(explainHeight) - 1);
      else if (input === "g") setExplainScroll(0);
      else if (input === "G") setExplainScroll(maxExplainScroll);
      else if (input === "r" && !explain.generating) explain.regenerate();
      return;
    }
    const pick = pickingRef.current;
    if (pick) {
      if (key.escape) setPicking(null);
      else if (key.upArrow || input === "k") setSkillCursor((c) => Math.max(0, c - 1));
      else if (key.downArrow || input === "j") setSkillCursor((c) => Math.min(skills.length - 1, c + 1));
      else if (key.return) void launch(pick, skillCursorRef.current);
      return;
    }
    if (filteringRef.current) {
      // The search box belongs to the tab it was opened on: issues or branches.
      const onBranches = tabRef.current === "branches";
      const onActivity = tabRef.current === "activity";
      const setQ = onActivity ? setActivityQuery : onBranches ? setBranchQuery : setQuery;
      const d = onActivity ? adispatch : onBranches ? bdispatch : dispatch;
      const count = onActivity ? activityRows.length : onBranches ? branchResults.length : visible.length;
      const height = onBranches ? branchRows : listHeight;
      if (key.escape) {
        setQ("");
        setFiltering(false);
      } else if (key.return) setFiltering(false);
      else if (key.upArrow || key.downArrow) {
        // Move through the results while typing, like fzf.
        const to = (onActivity ? anavRef : onBranches ? bnavRef : navRef).current.cursor + (key.upArrow ? -1 : 1);
        d({ type: "move", to: Math.max(0, Math.min(count - 1, to)), count, height });
        return;
      } else if (key.backspace || key.delete) setQ((q) => q.slice(0, -1));
      else if (key.ctrl && input === "u") setQ("");
      else if (key.ctrl && input === "w") setQ((q) => q.replace(/\S+\s*$/, ""));
      else if (input && !key.ctrl && !key.meta && !key.tab) setQ((q) => q + input);
      d({ type: "reset" });
      return;
    }
    if (key.ctrl && input === "c") return exit();
    if (key.tab) return setTab((t) => TAB_ORDER[(TAB_ORDER.indexOf(t) + 1) % TAB_ORDER.length] ?? "issues");
    if (input >= "1" && input <= "7" && input.length === 1) return setTab(TAB_ORDER[Number(input) - 1] ?? "issues");
    if (input === "I" || input === "P") return jumpLinked(input);
    if (input === "q") return exit();
    if (input === "i") return setShowDetail(!showDetailRef.current);
    if (input === "e" && (tabRef.current === "issues" || tabRef.current === "sessions")) {
      return openExplain(tabRef.current === "issues" ? hovered?.number : current?.number);
    }

    if (tabRef.current === "activity") {
      const moveActivity = (to: number | "up" | "down" | "pageUp" | "pageDown" | "end"): void =>
        adispatch({ type: "move", to, count: activityRows.length, height: listHeight });
      if (key.upArrow || input === "k") return moveActivity("up");
      if (key.downArrow || input === "j") return moveActivity("down");
      if (key.pageDown) return moveActivity("pageDown");
      if (key.pageUp) return moveActivity("pageUp");
      if (input === "g") return moveActivity(0);
      if (input === "G") return moveActivity("end");
      if (input === "r") return refreshActivity();
      if (input === "f" || input === "/") return setFiltering(true);
      if (key.escape && activityQuery) {
        setActivityQuery("");
        adispatch({ type: "reset" });
        return;
      }
      if (input === "t") {
        const next =
          ACTIVITY_FILTERS[(ACTIVITY_FILTERS.indexOf(activityFilterRef.current) + 1) % ACTIVITY_FILTERS.length] ??
          "all";
        setActivityFilter(next);
        adispatch({ type: "reset" });
        setFlash({ text: `Showing ${FILTER_LABEL[next]}`, tone: "info" });
        return;
      }
      if (input === "x") {
        setSeenAtOpen(new Date().toISOString());
        markSeen();
        setFlash({ text: "Marked everything as seen", tone: "info" });
        return;
      }
      const row = hoveredActivity?.type === "row" ? hoveredActivity : null;
      if (key.return && row?.bunched) {
        setExpandedActivity((prev) => {
          const next = new Set(prev);
          if (next.has(row.key)) next.delete(row.key);
          else next.add(row.key);
          return next;
        });
        return;
      }
      if (input === "o" && row) {
        const e = row.events[0];
        const url = e?.pr
          ? `https://github.com/${repo.slug}/pull/${e.pr}`
          : e?.issue
            ? `https://github.com/${repo.slug}/issues/${e.issue}`
            : null;
        if (url) {
          void exec(["open", url]);
          setFlash({ text: `Opened ${url}`, tone: "info" });
        }
      }
      return;
    }

    if (tabRef.current === "drafts") {
      const moveDraft = (to: number | "up" | "down" | "pageUp" | "pageDown" | "end"): void =>
        ddispatch({ type: "move", to, count: drafts.length, height: draftRows });
      if (key.upArrow || input === "k") return moveDraft("up");
      if (key.downArrow || input === "j") return moveDraft("down");
      if (key.pageDown) return moveDraft("pageDown");
      if (key.pageUp) return moveDraft("pageUp");
      if (input === "g") return moveDraft(0);
      if (input === "G") return moveDraft("end");
      if (input === "r") return refreshDrafts();
      if (input === "h") {
        setShowDecidedDrafts((v) => !v);
        ddispatch({ type: "reset" });
        return;
      }
      if (key.return) {
        if (!findRun || findRun.phase === "done") {
          setFlash({ text: "No find run is going — f starts one", tone: "info" });
          return;
        }
        const name = findRun.phase === "checking" ? SCEPTIC_WINDOW : FINDER_WINDOW;
        void attachWindow(name, `the ${findRun.phase === "checking" ? "sceptic" : "finder"}`, "Its session is gone");
        return;
      }
      if (input === "f") {
        const refusal = findRefusal(repo);
        if (refusal) {
          setFlash({ text: refusal.reason, tone: "error" });
          return;
        }
        ask(`Start a find run (${lensesOf(repo).join(", ")}) on ${repo.defaultBranch}? It only reads.`, async () => {
          const run = await startFind(repo);
          refreshDrafts();
          return `Find run started at ${run.headSha.slice(0, 7)} — enter jumps into its session`;
        });
        return;
      }
      if (input === "c") {
        if (!findRun || findRun.phase === "done") {
          setFlash({ text: "No find run is going", tone: "info" });
          return;
        }
        ask("Cancel the find run? What it found so far is thrown away.", async () => {
          await cancelFind(repo);
          refreshDrafts();
          return "Find run cancelled";
        });
        return;
      }
      const d = hoveredDraft;
      if (!d) return;
      if (input === "o") {
        // What goes to GitHub is read first: the pane is where the draft's whole text shows.
        if (!split) {
          setFlash({ text: "Turn the details pane on (i) and read the draft before opening it", tone: "error" });
          return;
        }
        try {
          const { title, body } = draftToOpen(repo, d.id, false);
          ask(`Open draft ${d.id} as an issue on ${repo.slug}: "${title.slice(0, 60)}"?`, async () => {
            const opened = await openDraft(repo, d.id, false, { title, body });
            refreshDrafts();
            return opened.issue
              ? `Draft ${d.id} opened as #${opened.issue.number} — ${opened.issue.url}`
              : `Draft ${d.id} opened — gh did not say which issue it became`;
          });
        } catch (e: unknown) {
          setFlash({ text: e instanceof Error ? e.message : String(e), tone: "error" });
        }
        return;
      }
      if (input === "x") {
        if (d.status !== "pending") {
          setFlash({ text: `Draft ${d.id} is already ${d.status}`, tone: "info" });
          return;
        }
        ask(`Reject draft ${d.id}? Later runs are told not to report it again.`, async () => {
          rejectDraft(repo, d.id, "");
          refreshDrafts();
          return `Draft ${d.id} rejected — \`issues drafts reject ${d.id} <why>\` from the terminal records a reason`;
        });
        return;
      }
      return;
    }

    if (tabRef.current === "worktrees") {
      const moveWorktree = (to: number | "up" | "down" | "pageUp" | "pageDown" | "end"): void =>
        wdispatch({ type: "move", to, count: worktrees.length, height: worktreeRows });
      if (key.upArrow || input === "k") return moveWorktree("up");
      if (key.downArrow || input === "j") return moveWorktree("down");
      if (key.pageDown) return moveWorktree("pageDown");
      if (key.pageUp) return moveWorktree("pageUp");
      if (input === "g") return moveWorktree(0);
      if (input === "G") return moveWorktree("end");
      if (input === "r") return refreshWorktrees();
      return;
    }

    if (tabRef.current === "branches") {
      const moveBranch = (to: number | "up" | "down" | "pageUp" | "pageDown" | "end"): void =>
        bdispatch({ type: "move", to, count: branchResults.length, height: branchRows });
      if (key.upArrow || input === "k") return moveBranch("up");
      if (key.downArrow || input === "j") return moveBranch("down");
      if (key.pageDown) return moveBranch("pageDown");
      if (key.pageUp) return moveBranch("pageUp");
      if (input === "g") return moveBranch(0);
      if (input === "G") return moveBranch("end");
      if (input === "r") return refreshBranches();
      if (input === "f" || input === "/") return setFiltering(true);
      if (key.escape && branchQuery) {
        setBranchQuery("");
        bdispatch({ type: "reset" });
        return;
      }
      if (input === "h") {
        setShowRemoteBranches(!showRemoteBranchesRef.current);
        bdispatch({ type: "reset" });
        return;
      }
      if (input === "o" && hoveredBranch) {
        if (!hoveredBranch.remote) {
          setFlash({ text: `${hoveredBranch.name} isn't on origin — nothing to open`, tone: "info" });
          return;
        }
        const url = `https://github.com/${repo.slug}/tree/${hoveredBranch.name}`;
        void exec(["open", url]);
        setFlash({ text: `Opened ${url}`, tone: "info" });
      }
      return;
    }

    if (tabRef.current === "prs") {
      const movePr = (to: number | "up" | "down" | "pageUp" | "pageDown" | "end"): void =>
        pdispatch({ type: "move", to, count: prList.length, height: prListRows });
      if (key.upArrow || input === "k") return movePr("up");
      if (key.downArrow || input === "j") return movePr("down");
      if (key.pageDown) return movePr("pageDown");
      if (key.pageUp) return movePr("pageUp");
      if (input === "g") return movePr(0);
      if (input === "G") return movePr("end");
      if (input === "r") return refreshPullRequestList();
      if (input === "t") return setShowPreview(!showPreviewRef.current);
      if (input === "o" && hoveredPr) {
        void exec(["open", hoveredPr.url]);
        setFlash({ text: `Opened ${hoveredPr.url}`, tone: "info" });
        return;
      }
      if (hoveredPr?.state === "MERGED" && (input === "m" || input === "f" || input === "p" || key.return)) {
        setFlash({ text: `PR #${hoveredPr.number} is already merged`, tone: "info" });
        return;
      }
      if (input === "c" && hoveredPr) {
        const pr = hoveredPr;
        if (hoveredPrReview?.phase !== "running") {
          setFlash({ text: `PR #${pr.number} has no AI review running`, tone: "info" });
          return;
        }
        ask(`Cancel PR #${pr.number}'s AI review? Its session closes; enter runs it again.`, async () => {
          await cancelPrReview(repo, pr.number);
          reload();
          refreshPullRequestList();
          return `PR #${pr.number}: AI review cancelled`;
        });
        return;
      }
      if (input === "h") {
        setShowMergedPrs(!showMergedPrsRef.current);
        pdispatch({ type: "reset" });
        return;
      }
      if (input === "f" && hoveredPr) {
        const pr = hoveredPr;
        const issue = trackedIssueForPr(repo, pr);
        const inputs = {
          pr,
          review: hoveredPrReview,
          merge: hoveredPrMerge,
          reviewFile: hoveredPrReview ? prReviewReportFile(repo, pr.number) : null,
        };
        const reasons = feedbackReasons(inputs);
        const refusal = sendBackBlocker(pr, issue, reasons);
        if (refusal) {
          const hint = refusal.code === "busy" ? " — wait for it, then p pushes" : "";
          setFlash({ text: `${refusal.reason}${hint}`, tone: refusal.code === "not-runner-pr" ? "error" : "info" });
          return;
        }
        if (!issue) return;
        ask(
          `Send PR #${pr.number} back to #${issue.number}'s fixer (${describeReasons(reasons)})? It fixes, the verifier checks, then p pushes.`,
          async () => {
            await sendPrBack(repo, issue, inputs);
            return `Sent PR #${pr.number} back to #${issue.number} (${describeReasons(reasons)}) — it shows as fixing; p pushes once it is verified`;
          },
        );
        return;
      }
      if (input === "p" && hoveredPr) {
        const issue = trackedIssueForPr(repo, hoveredPr);
        if (!issue) {
          setFlash({
            text: `PR #${hoveredPr.number} wasn't made by issue-runner — nothing local to push`,
            tone: "error",
          });
          return;
        }
        askPushToPr(issue.number);
        return;
      }
      if (input === "m" && hoveredPr) {
        const pr = hoveredPr;
        const refusal = mergeBlocker(pr, hoveredPrReview);
        if (refusal) {
          const hint =
            refusal.code === "no-review"
              ? " — enter runs one"
              : refusal.code === "review-outdated"
                ? " — enter reviews again"
                : "";
          setFlash({ text: `Not merging PR #${pr.number}: ${refusal.reason}${hint}`, tone: "error" });
          return;
        }
        setFlash({ text: `Checking PR #${pr.number} can merge…`, tone: "info" });
        void planMerge(repo, pr).then((plan) => {
          if (plan.conflict) {
            setFlash({ text: `Not merging PR #${pr.number}: ${plan.conflict}`, tone: "error" });
            return;
          }
          setFlash(null);
          const steps = [
            plan.approve
              ? `approve it as you`
              : plan.ownPr
                ? "skip approval (it's your own PR — GitHub doesn't allow it)"
                : "",
            plan.auto
              ? `turn on auto-merge (${plan.method}) — checks are still running`
              : `merge it into ${pr.baseRefName} (${plan.method}${plan.admin ? ", --admin past the branch rules" : ""})`,
          ].filter(Boolean);
          ask(`PR #${pr.number}: ${steps.join(", then ")}?`, async () => {
            const done = await mergePullRequest(repo, pr, plan);
            refreshPullRequestList();
            return done;
          });
        });
        return;
      }
      if (key.return && hoveredPr) {
        const pr = hoveredPr;
        if (hoveredPrReview?.phase === "running") {
          void attachWindow(
            hoveredPrReview.window,
            `PR #${pr.number} review`,
            `PR #${pr.number}'s review session is gone`,
          );
          return;
        }
        if (!prReviewSkillInstalled(repo)) {
          setFlash({ text: "The pr-review skill isn't installed (~/.claude/skills/pr-review)", tone: "error" });
          return;
        }
        ask(
          `Review PR #${pr.number} with the pr-review skill?${hoveredPrReview ? " Replaces the last review." : ""} Reads only — nothing is posted to GitHub.`,
          async () => {
            await startPrReview(repo, pr);
            reload();
            refreshPullRequestList();
            return `Reviewing PR #${pr.number} — enter jumps in; the verdict lands in the REVIEW column`;
          },
        );
      }
      return;
    }

    const onIssues = tabRef.current === "issues";
    const d = onIssues ? dispatch : sdispatch;
    const ids = onIssues ? issueIds : sessionIds;
    const move = (to: number | "up" | "down" | "pageUp" | "pageDown" | "end"): void =>
      d({ type: "move", to, count: ids.length, height: onIssues ? listHeight : sessionRows });
    if (key.upArrow || input === "k") return move("up");
    if (key.downArrow || input === "j") return move("down");
    if (key.pageDown) return move("pageDown");
    if (key.pageUp) return move("pageUp");
    if (input === "g") return move(0);
    if (input === "G") return move("end");

    if (!onIssues) {
      if (input === "r") {
        void runAction("Refreshing PRs", async () => {
          await refreshPrs();
          return "PRs refreshed";
        });
        return;
      }
      return sessionAction(input, key);
    }
    if (key.return) {
      const { selected, cursor } = navRef.current;
      const picked = selected.size > 0 ? [...selected] : issueIds.slice(cursor, cursor + 1);
      if (picked.length === 0) return;
      const only = selected.size === 0 ? picked[0] : undefined;
      const existing = only !== undefined ? state.issues[String(only)] : undefined;
      if (only && existing?.fixerSessionId && !existing.settledAt) {
        // Already has a session: show it instead of starting over (R there restarts).
        goToSession(only);
        setFlash({ text: `#${only} already has a session — enter jumps in, R restarts it`, tone: "info" });
        return;
      }
      setPicking(picked.sort((x, y) => x - y));
      setSkillCursor(0);
    } else if (key.escape) {
      setQuery("");
      dispatch({ type: "reset" });
    } else if (input === " ") dispatch({ type: "toggleCurrent", ids: issueIds, height: listHeight });
    else if (input === "a") dispatch({ type: "toggleAll", ids: issueIds });
    else if (input === "x") dispatch({ type: "clear" });
    else if (input === "/" || input === "f") setFiltering(true);
    else if (input === "r") refresh();
  };

  useInput((input, key) => {
    if (!busyRef.current && !confirmRef.current) setFlash(null);
    // Fast typing can arrive as one chunk ("j \rj"): replay it key by key.
    if (input.length > 1 && !key.ctrl && !key.meta) {
      for (const ch of input) handleKey(ch, CHUNK_KEYS[ch] ?? {});
      return;
    }
    handleKey(input, key);
  });

  // The wheel scrolls whatever is under the pointer: the pane, or the list.
  const onWheel = useEffectEvent((event: WheelEvent): void => {
    const step = event.direction === "down" ? 3 : -3;
    if (explainForRef.current !== null) {
      setExplainScroll((v) => Math.max(0, Math.min(maxExplainScroll, v + step)));
      return;
    }
    if (pickingRef.current) {
      setSkillCursor((c) => Math.max(0, Math.min(skills.length - 1, c + Math.sign(step))));
      return;
    }
    if (split && event.x > listWidth) {
      setDetailScroll((v) => Math.max(0, Math.min(maxDetailScroll, v + step)));
      return;
    }
    if (tabRef.current === "branches") {
      bdispatch({ type: "scroll", delta: step, count: branchResults.length, height: branchRows });
      return;
    }
    if (tabRef.current === "worktrees") {
      wdispatch({ type: "scroll", delta: step, count: worktrees.length, height: worktreeRows });
      return;
    }
    if (tabRef.current === "drafts") {
      ddispatch({ type: "scroll", delta: step, count: drafts.length, height: draftRows });
      return;
    }
    if (tabRef.current === "activity") {
      adispatch({ type: "scroll", delta: step, count: activityRows.length, height: listHeight });
      return;
    }
    if (tabRef.current === "prs") {
      if (previewOpen && event.y >= LIST_TOP_ROW + listPart) {
        setPreviewScroll((v) => Math.max(0, v - step));
        return;
      }
      pdispatch({ type: "scroll", delta: step, count: prList.length, height: prListRows });
      return;
    }
    const onIssues = tabRef.current === "issues";
    if (!onIssues && previewOpen && event.y >= LIST_TOP_ROW + listPart) {
      // Over the terminal: look back through its history (down returns to live).
      setPreviewScroll((v) => Math.max(0, v - step));
      return;
    }
    const listRows = onIssues ? listHeight : sessionRows;
    (onIssues ? dispatch : sdispatch)({
      type: "scroll",
      delta: step,
      count: onIssues ? visible.length : sessionList.length,
      height: listRows,
    });
  });
  useEffect(() => {
    const listener = (event: WheelEvent): void => onWheel(event);
    mouse.wheel.on("wheel", listener);
    return () => {
      mouse.wheel.off("wheel", listener);
    };
  }, [mouse]);

  // ── Render ─────────────────────────────────────────────────────────────
  const paneElement =
    split &&
    (pane ? (
      <ScrollPane header={pane.header} doc={pane.doc} scroll={detailScroll} width={detailWidth} height={listHeight} />
    ) : (
      <ScrollPane
        header={[
          <Text color={theme.tertiary}>
            {tab === "issues"
              ? "No issue under the cursor"
              : tab === "prs"
                ? "No pull request under the cursor"
                : tab === "branches"
                  ? "No branch under the cursor"
                  : tab === "worktrees"
                    ? "No worktree under the cursor"
                    : tab === "drafts"
                      ? "No draft under the cursor — f starts a find run"
                      : tab === "activity"
                        ? "Nothing has happened yet"
                        : "No session selected"}
          </Text>,
        ]}
        doc={[]}
        scroll={0}
        width={detailWidth}
        height={listHeight}
      />
    ));

  return (
    <Box flexDirection="column" width={columns} height={rows}>
      <Box paddingX={1} gap={2}>
        <Text>
          <Text color={theme.accent}>◆ </Text>
          <Text color={theme.text} bold>
            {repo.slug}
          </Text>
          <Text color={theme.tertiary}> · base {repo.defaultBranch}</Text>
        </Text>
        <Box flexGrow={1} />
        <TabLabel k="1" icon={<IssueIcon />} label="Issues" count={issues.length} active={tab === "issues"} />
        <TabLabel
          k="2"
          icon={<Text color={theme.secondary}>{terminalGlyph()}</Text>}
          label="Sessions"
          count={allTracked.length - settledCount}
          active={tab === "sessions"}
        />
        <TabLabel k="3" icon={<PrIcon state="open" />} label="PRs" count={openPrCount} active={tab === "prs"} />
        <TabLabel
          k="4"
          icon={<Text color={theme.secondary}>{branchGlyph()}</Text>}
          label="Branches"
          count={branches.filter((b) => b.local).length}
          active={tab === "branches"}
        />
        <TabLabel
          k="5"
          icon={
            <Text color={unseenProblem ? theme.urgent : unseen.length > 0 ? theme.accentBright : theme.secondary}>
              {activityGlyph()}
            </Text>
          }
          label="Activity"
          count={unseen.length}
          active={tab === "activity"}
        />
        <TabLabel
          k="6"
          icon={<Text color={theme.secondary}>{branchGlyph()}</Text>}
          label="Worktrees"
          count={worktrees.length}
          active={tab === "worktrees"}
        />
        <TabLabel
          k="7"
          icon={
            <Text color={findRun && findRun.phase !== "done" ? theme.inProgress : theme.secondary}>{findGlyph()}</Text>
          }
          label="Drafts"
          count={pendingDraftCount}
          active={tab === "drafts"}
        />
      </Box>
      <Rule width={columns} />

      {explainFor !== null ? (
        <ExplainOverlay
          number={explainFor}
          title={explainTitle}
          state={explain}
          scroll={explainScroll}
          width={columns}
          height={explainHeight}
        />
      ) : picking ? (
        <SkillPicker skills={skills} cursor={skillCursor} issues={picking} height={listHeight + 2} />
      ) : tab === "activity" ? (
        <>
          <Box paddingX={1}>
            {filtering || activityQuery ? (
              <Text>
                <Text color={theme.accentBright}>search </Text>
                <Text color={theme.text}>{activityQuery}</Text>
                {filtering && <Text color={theme.accentBright}>▏</Text>}
                <Text color={theme.tertiary}>
                  {"  "}
                  {activityShown.length} events
                </Text>
              </Text>
            ) : (
              <Text color={theme.tertiary}>
                {activityLoading && activity.length === 0
                  ? "Reading activity…"
                  : "What happened to your issues and PRs"}
                <Text color={theme.quaternary}> · newest first</Text>
              </Text>
            )}
            <Box flexGrow={1} />
            <Text>
              <Text color={theme.quaternary}>t </Text>
              <Text
                color={
                  activityFilter === "problems"
                    ? theme.urgent
                    : activityFilter === "all"
                      ? theme.tertiary
                      : theme.accentBright
                }
              >
                {FILTER_LABEL[activityFilter]}
              </Text>
              {seenAtOpen && activity.some(isNewEvent) && (
                <Text color={theme.accentBright}>
                  {"   • "}
                  {activity.filter(isNewEvent).length} new since you were here
                </Text>
              )}
            </Text>
          </Box>
          <Rule width={columns} />
          <Box height={listHeight}>
            <Box flexDirection="column" width={listWidth} height={listHeight} overflow="hidden">
              {activityRows.length === 0 ? (
                <Box paddingX={1}>
                  <Text color={theme.tertiary}>
                    {activityQuery
                      ? `No events match “${activityQuery}”`
                      : activityFilter !== "all"
                        ? `No ${FILTER_LABEL[activityFilter]} — t shows more`
                        : "Nothing yet. Start an issue and its steps show up here."}
                  </Text>
                </Box>
              ) : (
                activityRows
                  .slice(anav.offset, anav.offset + listHeight)
                  .map((item, i) =>
                    item.type === "day" ? (
                      <DayRow
                        key={item.key}
                        label={item.label}
                        events={item.events}
                        active={anav.offset + i === anav.cursor}
                        newCount={item.events.filter(isNewEvent).length}
                      />
                    ) : (
                      <ActivityRow
                        key={item.key}
                        events={item.events}
                        child={item.child}
                        bunched={item.bunched}
                        expanded={expandedActivity.has(item.key)}
                        active={anav.offset + i === anav.cursor}
                        isNew={item.events.some(isNewEvent)}
                        title={listWidth >= 100 && item.events[0] ? titleOfEvent(item.events[0]) : null}
                      />
                    ),
                  )
              )}
            </Box>
            {paneElement}
          </Box>
        </>
      ) : tab === "drafts" ? (
        <>
          <Box paddingX={1}>
            <Text color={findRun && findRun.phase !== "done" ? theme.inProgress : theme.tertiary} wrap="truncate-end">
              {runLine(findRun, now)}
            </Text>
            <Box flexGrow={1} />
            <Text color={theme.quaternary}>
              {pendingDraftCount} waiting · {draftsList?.rate.opened ?? 0} opened · {draftsList?.rate.rejected ?? 0}{" "}
              rejected
            </Text>
          </Box>
          <Rule width={columns} />
          <Box height={listHeight}>
            <Box flexDirection="column" width={listWidth} height={listHeight} overflow="hidden">
              <DraftsHeaderRow />
              {drafts.length === 0 ? (
                <Box paddingX={1}>
                  <Text color={theme.tertiary}>
                    {showDecidedDrafts ? "No drafts yet" : "No drafts waiting"} — f looks for problems on{" "}
                    {repo.defaultBranch}
                  </Text>
                </Box>
              ) : (
                drafts
                  .slice(dnav.offset, dnav.offset + draftRows)
                  .map((d, i) => (
                    <DraftRow key={d.id} d={d} active={drafts[dnav.offset + i] === hoveredDraft} now={now} />
                  ))
              )}
            </Box>
            {paneElement}
          </Box>
        </>
      ) : tab === "worktrees" ? (
        <>
          <Box paddingX={1}>
            <Text color={theme.tertiary}>
              {worktreesLoading && worktrees.length === 0
                ? "Reading worktrees…"
                : "Worktrees of this repo, main checkout first"}
              <Text color={theme.quaternary}> · read-only</Text>
            </Text>
            <Box flexGrow={1} />
            <Text color={theme.quaternary}>
              {worktrees.filter((w) => w.owner.kind !== "main" && w.owner.kind !== "other").length} issue-runner ·{" "}
              {worktrees.filter((w) => w.changes.length > 0).length} with changes
            </Text>
          </Box>
          <Rule width={columns} />
          <Box height={listHeight}>
            <Box flexDirection="column" width={listWidth} height={listHeight} overflow="hidden">
              <WorktreesHeaderRow base={repo.defaultBranch} />
              {worktreesError && worktrees.length === 0 ? (
                <Box paddingX={1}>
                  <Text color={theme.urgent}>{worktreesError}</Text>
                </Box>
              ) : (
                worktrees
                  .slice(wnav.offset, wnav.offset + worktreeRows)
                  .map((w, i) => (
                    <WorktreeRow
                      key={w.path}
                      w={w}
                      issue={issueOfWorktree(w)}
                      active={wnav.offset + i === wnav.cursor}
                      now={now}
                    />
                  ))
              )}
            </Box>
            {paneElement}
          </Box>
        </>
      ) : tab === "branches" ? (
        <>
          <Box paddingX={1}>
            {filtering || branchQuery ? (
              <Text>
                <Text color={theme.accentBright}>search </Text>
                <Text color={theme.text}>{branchQuery}</Text>
                {filtering && <Text color={theme.accentBright}>▏</Text>}
                <Text color={theme.tertiary}>
                  {"  "}
                  {branchResults.length} branches{branchQuery.trim() ? " · best match first" : ""}
                </Text>
              </Text>
            ) : (
              <Text color={theme.tertiary}>
                {branchesLoading && branches.length === 0
                  ? "Reading branches…"
                  : showRemoteBranches
                    ? "Local and origin branches, newest commit first"
                    : "Local branches, newest commit first"}
                <Text color={theme.quaternary}> · as of your last fetch</Text>
              </Text>
            )}
            <Box flexGrow={1} />
            <Text color={theme.quaternary}>
              {branches.filter((b) => b.local).length} local · {branches.filter((b) => b.remote).length} on origin
            </Text>
          </Box>
          <Rule width={columns} />
          <Box height={listHeight}>
            <Box flexDirection="column" width={listWidth} height={listHeight} overflow="hidden">
              <BranchesHeaderRow wide={listWidth >= 90} base={repo.defaultBranch} />
              {branchesError && branches.length === 0 ? (
                <Box paddingX={1}>
                  <Text color={theme.urgent}>{branchesError}</Text>
                </Box>
              ) : !branchesLoading && branchResults.length === 0 ? (
                <Box paddingX={1}>
                  <Text color={theme.tertiary}>
                    {branchQuery ? `No branches match “${branchQuery}”` : "No branches"}
                  </Text>
                </Box>
              ) : (
                branchResults
                  .slice(bnav.offset, bnav.offset + branchRows)
                  .map(({ b, ranges }, i) => (
                    <BranchRow
                      key={b.name}
                      b={b}
                      pr={prByBranch.get(b.name) ?? null}
                      active={bnav.offset + i === bnav.cursor}
                      now={now}
                      wide={listWidth >= 90}
                      ranges={ranges}
                    />
                  ))
              )}
            </Box>
            {paneElement}
          </Box>
        </>
      ) : tab === "prs" ? (
        <>
          <Box paddingX={1}>
            <Text color={theme.tertiary}>
              {prsLoading && pullRequests.length === 0
                ? "Loading pull requests…"
                : showMergedPrs
                  ? "Open pull requests, then recently merged"
                  : "Open pull requests"}
            </Text>
            <Box flexGrow={1} />
            <Text color={prsRefreshing ? theme.inProgress : theme.quaternary}>
              {prsRefreshing
                ? "◌ updating…"
                : prsUpdatedAt
                  ? `updated ${Math.max(0, Math.round((now - prsUpdatedAt) / 1000))}s ago · every 30 s`
                  : ""}
            </Text>
            {prsError && pullRequests.length > 0 && (
              <Text color={theme.high} wrap="truncate-end">
                {"  "}couldn't update: {prsError.slice(0, 60)}
              </Text>
            )}
          </Box>
          <Rule width={columns} />
          <Box height={listHeight}>
            <Box flexDirection="column" width={listWidth} height={listHeight} overflow="hidden">
              <Box flexDirection="column" height={prListRows} overflow="hidden">
                {prsError && pullRequests.length === 0 ? (
                  <Box paddingX={1}>
                    <Text color={theme.urgent}>{prsError}</Text>
                  </Box>
                ) : !prsLoading && prList.length === 0 ? (
                  <Box paddingX={1}>
                    <Text color={theme.tertiary}>No open pull requests</Text>
                  </Box>
                ) : (
                  prList
                    .slice(pnav.offset, pnav.offset + prListRows)
                    .map((pr, i) => (
                      <PrRow
                        key={pr.number}
                        pr={pr}
                        active={pnav.offset + i === pnav.cursor}
                        now={now}
                        wide={listWidth >= 100}
                        verdict={
                          <PrStatusCell
                            state={prReviews.get(pr.number) ?? null}
                            outdated={isReviewOutdated(pr, prReviews.get(pr.number) ?? null)}
                            merge={prMerges.get(pr.number) ?? null}
                            autoMerge={!!pr.autoMergeRequest}
                            merged={pr.state === "MERGED"}
                            issueStatus={pr.state === "OPEN" ? (trackedIssueForPr(repo, pr)?.status ?? null) : null}
                          />
                        }
                      />
                    ))
                )}
              </Box>
              {previewOpen && (
                <>
                  <Rule width={listWidth} />
                  <TerminalPreview
                    issue={hoveredPr?.number ?? null}
                    role={hoveredPrReview ? "AI review" : null}
                    empty={`No AI review for #${hoveredPr?.number ?? ""} yet — enter runs one`}
                    missing={preview.missing}
                    hint={hoveredPrReview ? "enter to type · t hides" : "t hides"}
                    liveness={hoveredPrReview?.phase === "running" ? "running" : "ended"}
                    lines={preview.lines}
                    ready={preview.ready}
                    scrollBack={previewScroll}
                    width={listWidth}
                    height={previewRows}
                  />
                </>
              )}
            </Box>
            {paneElement}
          </Box>
        </>
      ) : tab === "issues" ? (
        <>
          <Box paddingX={1}>
            {filtering || query ? (
              <Text>
                <Text color={theme.accentBright}>search </Text>
                <Text color={theme.text}>{query}</Text>
                {filtering && <Text color={theme.accentBright}>▏</Text>}
                <Text color={theme.tertiary}>
                  {"  "}
                  {visible.length} of {issues.length}
                  {query.trim() ? " · best match first" : ""}
                </Text>
              </Text>
            ) : (
              <Text color={theme.tertiary}>{loading ? "Loading issues…" : error ? "" : "Open issues"}</Text>
            )}
            <Box flexGrow={1} />
            {nav.selected.size > 0 && <Text color={theme.accentBright}>{nav.selected.size} selected</Text>}
          </Box>
          <Rule width={columns} />
          <Box height={listHeight}>
            <Box flexDirection="column" width={listWidth} height={listHeight} overflow="hidden">
              {error && issues.length === 0 ? (
                <Box paddingX={1}>
                  <Text color={theme.urgent}>{error}</Text>
                </Box>
              ) : !loading && visible.length === 0 ? (
                <Box paddingX={1}>
                  <Text color={theme.tertiary}>No issues match “{query}”</Text>
                </Box>
              ) : (
                visible
                  .slice(nav.offset, nav.offset + listHeight)
                  .map((issue, i) => (
                    <IssueRow
                      key={issue.number}
                      issue={issue}
                      active={nav.offset + i === nav.cursor}
                      selected={nav.selected.has(issue.number)}
                      status={state.issues[String(issue.number)]?.status ?? null}
                      now={now}
                      wide={listWidth >= 100}
                      roomy={listWidth >= 80}
                      match={query ? matchOf.get(issue.number) : null}
                    />
                  ))
              )}
            </Box>
            {paneElement}
          </Box>
        </>
      ) : (
        <>
          <Box paddingX={1}>
            <Text color={theme.tertiary}>
              {showSettled ? "All sessions, settled included" : "Sessions"}
              <Text color={theme.quaternary}> · tmux {repo.tmuxSession}</Text>
            </Text>
            <Box flexGrow={1} />
            <Text>
              <Text color={fixingCount >= slots ? theme.inProgress : theme.secondary}>
                {fixingCount}/{slots} fixing
              </Text>
              {waitingCount > 0 && <Text color={theme.tertiary}> · {waitingCount} waiting for a slot</Text>}
              <Text color={theme.quaternary}> · +/- slots</Text>
              {settledCount > 0 && <Text color={theme.quaternary}>{"   "}</Text>}
            </Text>
            {settledCount > 0 && (
              <Text color={theme.tertiary}>
                {settledCount} settled{showSettled ? "" : " hidden"}
              </Text>
            )}
          </Box>
          <Rule width={columns} />
          <Box height={listHeight}>
            <Box flexDirection="column" width={listWidth} height={listHeight} overflow="hidden">
              <Box flexDirection="column" height={listPart} overflow="hidden">
                <SessionsHeaderRow wide={listWidth >= 115} />
                {sessionList.length === 0 ? (
                  <Box paddingX={1}>
                    <Text color={theme.tertiary}>
                      {allTracked.length === 0
                        ? "Nothing started yet. Pick issues on the Issues tab and press enter."
                        : "Everything is settled — h shows settled sessions."}
                    </Text>
                  </Box>
                ) : (
                  visibleRows(sessionListRows, snav.offset, snav.cursor, sessionRows).map((row) =>
                    row.type === "group" ? (
                      <Box key={`g-${row.group}`} paddingX={1}>
                        <Text color={theme.tertiary} bold>
                          {GROUP_LABEL[row.group]}
                        </Text>
                        <Text color={theme.quaternary}> · {row.count}</Text>
                      </Box>
                    ) : (
                      <SessionRow
                        key={row.issue.number}
                        issue={row.issue}
                        info={sessions[String(row.issue.number)]}
                        stat={stats[String(row.issue.number)]}
                        active={row.index === snav.cursor}
                        wide={listWidth >= 115}
                        now={now}
                      />
                    ),
                  )
                )}
              </Box>
              {previewOpen && (
                <>
                  <Rule width={listWidth} />
                  <TerminalPreview
                    issue={current?.number ?? null}
                    role={previewRole}
                    liveness={previewRole ? (currentInfo?.[previewRole] ?? "none") : "none"}
                    lines={preview.lines}
                    ready={preview.ready}
                    scrollBack={previewScroll}
                    width={listWidth}
                    height={previewRows}
                  />
                </>
              )}
            </Box>
            {paneElement}
          </Box>
        </>
      )}

      <Rule width={columns} />
      <Box paddingX={1} gap={2}>
        {confirm ? (
          <Text wrap="truncate-end">
            <Text color={theme.high}>{confirm.message}</Text>
            <Text color={theme.secondary}> y</Text>
            <Text color={theme.tertiary}> confirm · any other key cancels</Text>
          </Text>
        ) : flash ? (
          <Text color={flash.tone === "error" ? theme.urgent : theme.accentBright} wrap="truncate-end">
            {busy ? "◌ " : ""}
            {flash.text}
          </Text>
        ) : explainFor !== null ? (
          <>
            <KeyHint k="↑↓ wheel" label="kaydır" />
            <KeyHint k="space" label="sayfa" />
            <KeyHint k="r" label="yeniden yaz" />
            <KeyHint k="esc" label="kapat" />
          </>
        ) : picking ? (
          <>
            <KeyHint k="↑↓" label="choose" />
            <KeyHint k="enter" label="start" />
            <KeyHint k="esc" label="back" />
          </>
        ) : filtering ? (
          <>
            <KeyHint k="type" label="search" />
            <KeyHint k="↑↓" label="move" />
            <KeyHint k="enter" label="keep" />
            <KeyHint k="ctrl-w" label="del word" />
            <KeyHint k="esc" label="clear" />
          </>
        ) : tab === "issues" ? (
          <>
            <KeyHint k="↑↓" label="move" />
            <KeyHint k="space" label="select" />
            <KeyHint k="a" label="all" />
            <KeyHint
              k="enter"
              label={
                nav.selected.size === 0 && hoveredTracked?.fixerSessionId && !hoveredTracked.settledAt
                  ? "go to session"
                  : "start"
              }
            />
            <KeyHint k="P" label="PR" />
            <KeyHint k="f" label="search" />
            <KeyHint k="e" label="explain" />
            <KeyHint k="i" label="details" />
            <KeyHint k="r" label="refresh" />
            <KeyHint k="tab" label="sessions" />
            <KeyHint k="q" label="quit" />
          </>
        ) : tab === "activity" ? (
          <>
            <KeyHint k="↑↓" label="move" />
            <KeyHint k="enter" label="unfold" />
            <KeyHint k="t" label="filter" />
            <KeyHint k="f" label="search" />
            <KeyHint k="I" label="issue" />
            <KeyHint k="P" label="PR" />
            <KeyHint k="o" label="open" />
            <KeyHint k="x" label="mark seen" />
            <KeyHint k="i" label="details" />
            <KeyHint k="q" label="quit" />
          </>
        ) : tab === "drafts" ? (
          <>
            <KeyHint k="↑↓" label="move" />
            <KeyHint k="o" label="open as issue" />
            <KeyHint k="x" label="reject" />
            <KeyHint k="f" label="find" />
            {findRun && findRun.phase !== "done" && <KeyHint k="enter" label="session" />}
            {findRun && findRun.phase !== "done" && <KeyHint k="c" label="cancel run" />}
            <KeyHint k="h" label={showDecidedDrafts ? "waiting only" : "all"} />
            <KeyHint k="i" label="details" />
            <KeyHint k="q" label="quit" />
          </>
        ) : tab === "worktrees" ? (
          <>
            <KeyHint k="↑↓" label="move" />
            <KeyHint k="I" label="issue" />
            <KeyHint k="P" label="PR" />
            <KeyHint k="i" label="details" />
            <KeyHint k="r" label="refresh" />
            <KeyHint k="q" label="quit" />
          </>
        ) : tab === "branches" ? (
          <>
            <KeyHint k="↑↓" label="move" />
            <KeyHint k="f" label="search" />
            <KeyHint k="P" label="PR" />
            <KeyHint k="I" label="issue" />
            <KeyHint k="o" label="open on GitHub" />
            <KeyHint k="h" label={showRemoteBranches ? "local only" : "all"} />
            <KeyHint k="i" label="details" />
            <KeyHint k="r" label="refresh" />
            <KeyHint k="q" label="quit" />
          </>
        ) : tab === "prs" ? (
          <>
            <KeyHint k="↑↓" label="move" />
            <KeyHint k="enter" label={hoveredPrReview?.phase === "running" ? "jump into review" : "AI review"} />
            {hoveredPrReview?.phase === "running" && <KeyHint k="c" label="cancel review" />}
            <KeyHint k="I" label="issue" />
            <KeyHint k="m" label="merge" />
            <KeyHint k="f" label="send back" />
            <KeyHint k="p" label="push" />
            <KeyHint k="h" label={showMergedPrs ? "hide merged" : "merged"} />
            <KeyHint k="o" label="open" />
            <KeyHint k="t" label={showPreview ? "hide terminal" : "terminal"} />
            <KeyHint k="i" label="details" />
            <KeyHint k="r" label="refresh" />
            <KeyHint k="tab" label="issues" />
            <KeyHint k="q" label="quit" />
          </>
        ) : (
          <>
            <KeyHint k="enter" label="attach" />
            <KeyHint k="w" label="verifier" />
            <KeyHint k="p" label="PR" />
            <KeyHint k="e" label="explain" />
            <KeyHint k="P" label="PR" />
            <KeyHint k="o" label="open" />
            {reviewEnabled(repo) && <KeyHint k="b" label="review" />}
            <KeyHint k="v" label="verify" />
            {current?.parked && <KeyHint k="l" label="release" />}
            {current && isPlanReady(current) && <KeyHint k="A" label="approve plan" />}
            <KeyHint k="R" label="restart" />
            <KeyHint k="s" label="settle" />
            <KeyHint k="d" label="discard" />
            <KeyHint k="t" label={showPreview ? "hide terminal" : "terminal"} />
            <KeyHint k="h" label={showSettled ? "hide settled" : "settled"} />
            <KeyHint k="tab" label="PRs" />
          </>
        )}
      </Box>
    </Box>
  );
};

export const runTui = async (repo: RepoContext): Promise<void> => {
  const mouse = createMouseInput();
  const instance = render(<App repo={repo} mouse={mouse} />, { alternateScreen: true, stdin: mouse.stdin });
  try {
    await instance.waitUntilExit();
  } finally {
    mouse.dispose();
  }
};
