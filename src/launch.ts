import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { baselineBlock } from "./baseline";
import { claudeArgs, claudeCommand, DEFAULT_MAX_ROUNDS, maxSessionsOf } from "./config";
import { budgetOf, issueCost } from "./cost";
import { logEvent } from "./events";
import { shellQuote } from "./exec";
import { activeFindCount, syncFinder } from "./finder/finder";
import { diffStat } from "./git";
import { fetchIssue } from "./github";
import { BEAT_EVERY_MS, holdsAutomation } from "./lock";
import { PARK_LABEL } from "./park";
import {
  activePrReviewCount,
  closeFinishedPrReviews,
  logPrReviewVerdicts,
  markPrReviewInterrupted,
  runningPrReviews,
} from "./pr-review/pr-review";
import {
  budgetRaisedMessage,
  buildPrompt,
  buildVerifierPrompt,
  feedbackMessage,
  interruptedMessage,
  planRejectedMessage,
} from "./prompts";
import { lostSession, lostTracker } from "./recovery";
import type { RepoContext } from "./repo";
import {
  activeReviewCount,
  activeReviews,
  markReviewInterrupted,
  reviewWindowName,
  syncReviews,
} from "./review/review";
import {
  enforce,
  messageBlocker,
  overBudgetBlocker,
  planBlocker,
  releaseBlocker,
  retryBlocker,
  reverifyBlocker,
} from "./rules";
import type { SetupStage } from "./setup-stage";
import { readSetupStage, writeSetupStage } from "./setup-stage";
import type { Skill } from "./skills";
import { listSkills } from "./skills";
import type { ParkCode, Parked, TrackedIssue } from "./state";
import { getIssue, issueDir, readState, trackIssues, updateIssue } from "./state";
import { killWindow, listWindows, openWindow, sendLine, verifierWindowName, windowName } from "./tmux";
import { shortUsd } from "./usage";
import { isNoVerdict, noVerdictNote, parseVerdict } from "./verdict";
import { ensureWorktree } from "./worktree";

export type SessionLiveness = "running" | "ended" | "none";

export type IssueFiles = {
  dir: string;
  prompt: string;
  script: string;
  status: string;
  report: string;
  ended: string;
  setupDone: string;
  /** What the fixer is setting up right now (src/setup-stage.ts); gone once Claude starts. */
  stage: string;
  /** Output of the `setup` commands, from the last time they ran. */
  setupLog: string;
  verifyPrompt: string;
  verifyScript: string;
  verdict: string;
  verifyReport: string;
  verifyEnded: string;
  prBody: string;
  prFeedback: string;
  /** The investigation report the user approved, kept for the fixer that follows it. */
  plan: string;
};

export const issueFiles = (repo: RepoContext, number: number): IssueFiles => {
  const dir = issueDir(repo, number);
  return {
    dir,
    prompt: join(dir, "prompt.md"),
    script: join(dir, "run.zsh"),
    status: join(dir, "status"),
    report: join(dir, "report.md"),
    ended: join(dir, "ended"),
    setupDone: join(dir, "setup-done"),
    stage: join(dir, "stage"),
    setupLog: join(dir, "setup.log"),
    verifyPrompt: join(dir, "verify-prompt.md"),
    verifyScript: join(dir, "verify.zsh"),
    verdict: join(dir, "verdict"),
    verifyReport: join(dir, "verify-report.md"),
    verifyEnded: join(dir, "verify-ended"),
    prBody: join(dir, "pr-body.md"),
    prFeedback: join(dir, "pr-feedback.md"),
    plan: join(dir, "plan.md"),
  };
};

/** Skills that only read and report — no code changes, no setup, no verifier. */
export const isReadOnlySkill = (skill: string | null): boolean => skill === "investigate";

const COLOR = { accent: "\\e[38;2;94;106;210m", dim: "\\e[38;2;138;143;152m", reset: "\\e[0m" };

export type LauncherParams = {
  repo: RepoContext;
  number: number;
  role: "fixer" | "verifier";
  skill: string;
  worktree: string;
  sessionId: string;
  /** Resume `sessionId` instead of starting it. */
  resume: boolean;
  /** First message: a prompt file (new session) or a line (resumed session). */
  promptFile?: string;
  message?: string;
};

export const launcherScript = (p: LauncherParams): string => {
  const f = issueFiles(p.repo, p.number);
  const claude = claudeCommand(p.repo.config);
  const args = claudeArgs(p.repo.config).map(shellQuote).join(" ");
  const runSetup = p.role === "fixer" && !isReadOnlySkill(p.skill);
  const stage = (name: string): string => `stage ${shellQuote(name)}`;
  const copyFiles = p.repo.config.copyFiles ?? [];
  const copy = copyFiles
    .map((file) => {
      const from = shellQuote(join(p.repo.root, file));
      const to = shellQuote(file);
      return `[[ -f ${from} && ! -e ${to} ]] && mkdir -p "$(dirname ${to})" && cp ${from} ${to} && print -r -- ${shellQuote(`  copied ${file}`)}`;
    })
    .join("\n");
  const log = shellQuote(f.setupLog);
  // Output goes to the window and to setup.log, which the dashboard shows while it runs or after it fails.
  const setup = (p.repo.config.setup ?? [])
    .map(
      (cmd) =>
        `  ${stage(`setup: ${cmd}`)}\n` +
        // The command is shown with `print -r` from a quoted string: pasted into double quotes, its
        // `$(…)` and `$VAR` would be run by the lines that only show it, and `\n` would be rewritten.
        `  echo -n "${COLOR.dim}"; print -rn -- ${shellQuote(`▸ ${cmd}`)}; echo "${COLOR.reset}"; print -r -- ${shellQuote(`▸ ${cmd}`)} >> ${log}\n` +
        `  zsh -c ${shellQuote(cmd)} 2>&1 | tee -a ${log}\n` +
        `  (( pipestatus[1] == 0 )) || { print -r -- ${shellQuote(`BLOCKED: setup failed: ${cmd}`)} > "$ISSUE_RUNNER_STATUS"; rm -f "$ISSUE_RUNNER_STAGE"; echo "setup failed"; exec zsh -i; }`,
    )
    .join("\n");
  // After `--`: the first message is the user's text, and one that starts with `-` is not an option of `claude`.
  const first = p.promptFile
    ? ` -- "$(cat ${shellQuote(p.promptFile)})"`
    : p.message
      ? ` -- ${shellQuote(p.message)}`
      : "";
  const run = p.resume
    ? `${shellQuote(claude)} ${args} --resume ${p.sessionId}${first}`
    : `${shellQuote(claude)} ${args} --session-id ${p.sessionId}${first}`;
  const ended = p.role === "fixer" ? f.ended : f.verifyEnded;
  const setupBlock = runSetup
    ? `if [[ ! -f ${shellQuote(f.setupDone)} ]]; then\n  : > ${log}\n${setup || "  :"}\n  touch ${shellQuote(f.setupDone)}\nfi`
    : "";
  return `#!/bin/zsh
# generated by issue-runner for ${p.repo.slug}#${p.number} (${p.role})
cd ${shellQuote(p.worktree)} || exit 1
export PATH=${shellQuote(process.env.PATH ?? "")}
export ISSUE_RUNNER_ISSUE=${p.number}
export ISSUE_RUNNER_SESSION=${p.role}
export ISSUE_RUNNER_STATUS=${shellQuote(f.status)}
export ISSUE_RUNNER_REPORT=${shellQuote(f.report)}
export ISSUE_RUNNER_VERDICT=${shellQuote(f.verdict)}
export ISSUE_RUNNER_VERIFY_REPORT=${shellQuote(f.verifyReport)}
export ISSUE_RUNNER_STAGE=${shellQuote(f.stage)}
stage() { printf '%s\\t%s\\n' "$1" "$(date +%s)" > "$ISSUE_RUNNER_STAGE"; }
echo "${COLOR.accent}◆${COLOR.reset} issue-runner · \\e[1m${p.repo.slug}#${p.number}${COLOR.reset} · ${p.role} · ${p.skill}"
echo "${COLOR.dim}detach with ctrl-b d — the session keeps running${COLOR.reset}"
${copyFiles.length > 0 ? stage("copy files") : ""}
${copy}
${setupBlock}
${p.role === "verifier" ? baselineBlock(p.repo) : ""}
rm -f "$ISSUE_RUNNER_STAGE"
${run}
touch ${shellQuote(ended)}
echo
echo "${COLOR.dim}session ended — resume with: claude --resume ${p.sessionId}${COLOR.reset}"
exec zsh -i
`;
};

const workingCount = (repo: RepoContext): number =>
  Object.values(readState(repo).issues).filter((i) => i.status === "fixing" && !i.settledAt).length +
  activeReviewCount(repo) +
  activePrReviewCount(repo) +
  activeFindCount(repo);

const maxSessions = (repo: RepoContext): number => maxSessionsOf(repo.home);

/** Whether another fixer may start now (config `maxSessions`). */
export const hasFreeSlot = (repo: RepoContext): boolean => workingCount(repo) < maxSessions(repo);

export type StartResult = { number: number; outcome: "started" | "resumed" | "running" | "waiting" };

type StartIssueOptions = {
  /** Start even when every session slot is taken (the scheduler's own call). */
  force?: boolean;
};

/**
 * Starts (or resumes) the fixer for one issue: worktree → prompt → tmux
 * window. A live session is left alone; an ended one with the same skill is
 * resumed with its context. When every slot is busy the issue waits.
 */
export const startIssue = async (
  repo: RepoContext,
  number: number,
  skill: Skill,
  options: StartIssueOptions = {},
): Promise<StartResult> => {
  const issue = await fetchIssue(repo, number);
  trackIssues(repo, [issue]);
  const tracked = getIssue(repo, number);
  enforce(overBudgetBlocker(tracked));
  const f = issueFiles(repo, number);

  const windows = await listWindows(repo.tmuxSession);
  if (windows.has(windowName(number)) && !existsSync(f.ended) && tracked.status === "fixing") {
    return { number, outcome: "running" };
  }
  // A verifier is judging the work right now: restarting the fixer would throw its verdict away.
  if (tracked.status === "verifying" && windows.has(verifierWindowName(number)) && !existsSync(f.verdict)) {
    return { number, outcome: "running" };
  }
  if (!options.force && workingCount(repo) >= maxSessions(repo)) {
    updateIssue(repo, number, { status: "queued", pendingSkill: skill.name, settledAt: null });
    return { number, outcome: "waiting" };
  }

  mkdirSync(f.dir, { recursive: true });
  writeSetupStage(f.stage, "worktree");
  try {
    await ensureWorktree(repo, tracked.branch, tracked.worktree);
  } catch (e: unknown) {
    rmSync(f.stage, { force: true });
    throw e;
  }

  const resume = tracked.fixerSessionId !== null && tracked.skill === skill.name && existsSync(f.prompt);
  const sessionId = resume && tracked.fixerSessionId ? tracked.fixerSessionId : randomUUID();
  if (!resume) {
    // A new investigation makes any earlier approved plan stale: only an approval writes plan.md again.
    if (isReadOnlySkill(skill.name)) rmSync(f.plan, { force: true });
    const planFile = !isReadOnlySkill(skill.name) && existsSync(f.plan) ? f.plan : undefined;
    writeFileSync(f.prompt, buildPrompt({ repo, issue, skill, branch: tracked.branch, planFile }));
    for (const file of [f.report, f.verdict, f.verifyReport]) rmSync(file, { force: true });
  }
  rmSync(f.status, { force: true });
  rmSync(f.ended, { force: true });
  writeFileSync(
    f.script,
    launcherScript({
      repo,
      number,
      role: "fixer",
      skill: skill.name,
      worktree: tracked.worktree,
      sessionId,
      resume,
      promptFile: resume ? undefined : f.prompt,
    }),
  );
  await killWindow(repo.tmuxSession, windowName(number));
  await openWindow(repo.tmuxSession, windowName(number), tracked.worktree, f.script);
  updateIssue(repo, number, {
    status: "fixing",
    skill: skill.name,
    pendingSkill: null,
    fixerSessionId: sessionId,
    sessions: resume
      ? tracked.sessions
      : [...tracked.sessions, { id: sessionId, role: "fixer", round: 1, startedAt: new Date().toISOString() }],
    verdict: resume ? tracked.verdict : null,
    round: resume ? Math.max(1, tracked.round) : 1,
    note: null,
    settledAt: null,
  });
  return { number, outcome: resume ? "resumed" : "started" };
};

/** Opens a fresh verifier session on the issue's worktree. */
export const startVerifier = async (repo: RepoContext, number: number): Promise<void> => {
  const tracked = getIssue(repo, number);
  const f = issueFiles(repo, number);
  const issue = await fetchIssue(repo, number);
  const sessionId = randomUUID();
  for (const file of [f.verdict, f.verifyReport, f.verifyEnded]) rmSync(file, { force: true });
  writeFileSync(f.verifyPrompt, buildVerifierPrompt({ repo, issue, tracked, reportFile: f.report }));
  writeFileSync(
    f.verifyScript,
    launcherScript({
      repo,
      number,
      role: "verifier",
      skill: tracked.skill ?? "fix",
      worktree: tracked.worktree,
      sessionId,
      resume: false,
      promptFile: f.verifyPrompt,
    }),
  );
  await killWindow(repo.tmuxSession, verifierWindowName(number));
  await openWindow(repo.tmuxSession, verifierWindowName(number), tracked.worktree, f.verifyScript);
  updateIssue(repo, number, {
    status: "verifying",
    verifierSessionId: sessionId,
    sessions: [
      ...tracked.sessions,
      { id: sessionId, role: "verifier", round: Math.max(1, tracked.round), startedAt: new Date().toISOString() },
    ],
    verdict: null,
    note: null,
  });
};

/** Sends the verifier's findings back to the fixer (its live session, or a resume). */
const sendBackToFixer = async (repo: RepoContext, tracked: TrackedIssue, reason: string): Promise<void> => {
  const f = issueFiles(repo, tracked.number);
  await deliverToFixer(repo, tracked, feedbackMessage(f.verifyReport, tracked.round + 1));
  updateIssue(repo, tracked.number, {
    status: "fixing",
    round: tracked.round + 1,
    verdict: "fail",
    note: `round ${tracked.round + 1}: ${reason}`,
  });
};

/**
 * Sends work back from its pull request (review findings, conflicts, CI): a new
 * fix → verify cycle on the same session and worktree. Round restarts at 1.
 */
export const sendPrFeedbackToFixer = async (
  repo: RepoContext,
  number: number,
  message: string,
  note: string,
): Promise<void> => {
  const tracked = getIssue(repo, number);
  if (!tracked.fixerSessionId) throw new Error(`#${number} has no fixer session to send this to`);
  await deliverToFixer(repo, tracked, message);
  // Sent by hand, the count of automatic send-backs starts over (the automatic path sets it again after this).
  updateIssue(repo, number, {
    status: "fixing",
    round: 1,
    verdict: null,
    note,
    settledAt: null,
    pendingSkill: null,
    prRounds: 0,
    sentBackFor: null,
  });
};

/** Types `message` into the fixer's live session, or resumes its ended session with it. */
const deliverToFixer = async (repo: RepoContext, tracked: TrackedIssue, message: string): Promise<void> => {
  const f = issueFiles(repo, tracked.number);
  rmSync(f.status, { force: true });
  const windows = await listWindows(repo.tmuxSession);
  const live = windows.has(windowName(tracked.number)) && !existsSync(f.ended);
  if (live) {
    await sendLine(repo.tmuxSession, windowName(tracked.number), message);
  } else if (tracked.fixerSessionId) {
    rmSync(f.ended, { force: true });
    writeFileSync(
      f.script,
      launcherScript({
        repo,
        number: tracked.number,
        role: "fixer",
        skill: tracked.skill ?? "fix",
        worktree: tracked.worktree,
        sessionId: tracked.fixerSessionId,
        resume: true,
        message,
      }),
    );
    await killWindow(repo.tmuxSession, windowName(tracked.number));
    await openWindow(repo.tmuxSession, windowName(tracked.number), tracked.worktree, f.script);
  }
};

/** A review starts its window only after fetching and checking out the PR: younger than this, a missing window is normal. */
const REVIEW_START_GRACE_MS = 60_000;

/** A review whose session is gone is marked interrupted: it frees its slot, and you run it again. */
const recoverLostReviews = async (repo: RepoContext, windows: Set<string>): Promise<void> => {
  const old = (startedAt: string): boolean => Date.now() - Date.parse(startedAt) > REVIEW_START_GRACE_MS;
  for (const { pr, state } of runningPrReviews(repo)) {
    if (lost.confirm(`pr:${pr}`, !windows.has(state.window) && old(state.startedAt))) {
      lost.forget(`pr:${pr}`);
      markPrReviewInterrupted(repo, pr);
    }
  }
  for (const record of activeReviews(repo)) {
    if (lost.confirm(`rv:${record.id}`, !windows.has(reviewWindowName(record.id)) && old(record.startedAt))) {
      lost.forget(`rv:${record.id}`);
      markReviewInterrupted(repo, record);
    }
  }
};

const parkedNow = (code: ParkCode, was?: Parked["was"]): Parked => ({
  code,
  at: new Date().toISOString(),
  ...(was ? { was } : {}),
});

/** Transcripts are read at most this often per issue: they grow all the time while a session works. */
const COST_CHECK_EVERY_MS = 30_000;
const costCheckedAt = new Map<string, number>();

/**
 * Stops a working issue that has used its budget (config `maxCost`, or what
 * releasing it raised that to): its windows are closed, the sessions stay
 * resumable, and the issue is parked. Returns whether it parked.
 */
const parkIfOverBudget = async (repo: RepoContext, issue: TrackedIssue): Promise<boolean> => {
  if (issue.status !== "fixing" && issue.status !== "verifying") return false;
  const budget = budgetOf(repo, issue);
  if (budget === null) return false;
  const key = `${repo.slug}#${issue.number}`;
  const now = Date.now();
  if (now - (costCheckedAt.get(key) ?? 0) < COST_CHECK_EVERY_MS) return false;
  costCheckedAt.set(key, now);
  const used = issueCost(repo, issue).total.usd;
  if (used < budget) return false;
  // A session that already wrote its line is done: this tick reads the result, it is not thrown away.
  const f = issueFiles(repo, issue.number);
  if (issue.status === "fixing" ? existsSync(f.status) : existsSync(f.verdict)) return false;
  await killWindow(repo.tmuxSession, windowName(issue.number));
  await killWindow(repo.tmuxSession, verifierWindowName(issue.number));
  updateIssue(repo, issue.number, {
    status: "blocked",
    note: `over budget: about ${shortUsd(used)} used of ${shortUsd(budget)} — release it to allow more`,
    parked: parkedNow("cost", issue.status),
  });
  return true;
};

export type SessionInfo = {
  fixer: SessionLiveness;
  verifier: SessionLiveness;
  /** Set while the fixer is still setting up, before Claude starts. */
  setup: SetupStage | null;
};
export type SessionsSnapshot = Record<string, SessionInfo>;

let syncing = false;
let findProblem: string | null = null;

const lost = lostTracker();

/**
 * Picks up sessions lost to a restart or a stopped tmux (src/recovery.ts):
 * a lost fixer is resumed with its context, a lost verifier starts fresh, and
 * one that is lost again right after is left `blocked` instead of looping.
 */
const recoverLostSessions = async (repo: RepoContext, windows: Set<string>): Promise<void> => {
  for (const issue of Object.values(readState(repo).issues)) {
    const f = issueFiles(repo, issue.number);
    const role = lostSession(
      issue.status,
      !!issue.settledAt,
      { window: windows.has(windowName(issue.number)), ended: existsSync(f.ended), signal: existsSync(f.status) },
      {
        window: windows.has(verifierWindowName(issue.number)),
        ended: existsSync(f.verifyEnded),
        signal: existsSync(f.verdict),
      },
    );
    const key = `issue:${issue.number}`;
    if (!lost.confirm(key, role !== null) || !role) continue;
    // A last look right before acting: recovering opens a window over whatever is there.
    const name = role === "fixer" ? windowName(issue.number) : verifierWindowName(issue.number);
    if ((await listWindows(repo.tmuxSession)).has(name)) {
      lost.forget(key);
      continue;
    }
    const giveUp = (why: string): void => {
      lost.forget(key);
      updateIssue(repo, issue.number, {
        status: "blocked",
        note: `the ${role} session is gone: ${why}`,
        parked: parkedNow("session-lost", role === "fixer" ? "fixing" : "verifying"),
      });
    };
    if (lost.tried(key)) {
      giveUp("it did not come back after recovering it");
      continue;
    }
    if (role === "fixer" && !issue.fixerSessionId) {
      giveUp("no session id to resume");
      continue;
    }
    lost.markTried(key);
    try {
      if (role === "fixer") await deliverToFixer(repo, issue, interruptedMessage);
      else await startVerifier(repo, issue.number);
      logEvent(repo, {
        kind: "recovered",
        issue: issue.number,
        text: role === "fixer" ? "its session was gone — fixer resumed" : "its session was gone — verifier restarted",
      });
    } catch (e: unknown) {
      giveUp(e instanceof Error ? e.message : String(e));
    }
  }
};

/** The last problem said per issue, so one that repeats every tick is logged once. */
const tickProblems = new Map<string, string>();

/** One issue's step of the tick: reads what its session wrote and moves it on. */
const advanceIssue = async (repo: RepoContext, issue: TrackedIssue, maxRounds: number): Promise<void> => {
  const f = issueFiles(repo, issue.number);
  if (await parkIfOverBudget(repo, issue)) return;
  if (issue.status === "fixing" && existsSync(f.status)) {
    const line = readFileSync(f.status, "utf8").trim();
    if (line.startsWith("BLOCKED")) {
      const note = line.replace(/^BLOCKED:?\s*/, "") || null;
      updateIssue(repo, issue.number, {
        status: "blocked",
        note,
        parked: parkedNow(note?.startsWith("setup failed") ? "setup" : "fixer-blocked"),
      });
    } else if (line === "DONE") {
      if (isReadOnlySkill(issue.skill)) {
        updateIssue(repo, issue.number, { status: "fixed", note: null });
        return;
      }
      const stat = await diffStat(repo, issue.branch);
      if (!stat || stat.commits === 0) {
        updateIssue(repo, issue.number, { status: "fixed", note: "no commits — nothing to verify" });
      } else {
        await startVerifier(repo, issue.number);
      }
    }
  } else if (issue.status === "verifying" || isNoVerdict(issue)) {
    // Also after "no verdict": a verifier resumed by hand may still write its line.
    const line = existsSync(f.verdict) ? readFileSync(f.verdict, "utf8") : "";
    const verdict = parseVerdict(line);
    // Config `closeWindows`: a verifier that gave its verdict has nothing left to do.
    if (verdict && repo.config.closeWindows) await killWindow(repo.tmuxSession, verifierWindowName(issue.number));
    if (verdict?.kind === "pass") {
      updateIssue(repo, issue.number, { status: "verified", verdict: "pass", note: null });
    } else if (verdict?.kind === "fail") {
      if (issue.round < maxRounds) {
        await sendBackToFixer(repo, issue, verdict.reason);
      } else {
        updateIssue(repo, issue.number, {
          status: "failed",
          verdict: "fail",
          note: verdict.reason,
          parked: parkedNow("rounds"),
        });
      }
    } else if (issue.status === "verifying" && existsSync(f.verifyEnded)) {
      // It ended and no verdict will come: stop waiting, and say so.
      updateIssue(repo, issue.number, {
        status: "blocked",
        verdict: null,
        note: noVerdictNote(line),
        parked: parkedNow("no-verdict"),
      });
    }
  }
};

/**
 * One tick of the automation. Reads what sessions wrote and moves issues on:
 * fixer `DONE` → verifier (or `fixed` when there is nothing to verify),
 * `BLOCKED` → blocked, verdict `PASS` → verified, `FAIL` → back to the fixer
 * until `maxRounds`, then failed. Then starts waiting issues while slots are
 * free. Returns which sessions are alive. Only the process holding the
 * automation lock moves issues on (src/lock.ts); the others just look.
 */
export const syncSessions = async (repo: RepoContext): Promise<SessionsSnapshot> => {
  const windows = await listWindows(repo.tmuxSession);
  const liveness = (name: string, endedFile: string): SessionLiveness =>
    existsSync(endedFile) ? "ended" : windows.has(name) ? "running" : "none";
  const snapshot: SessionsSnapshot = {};
  for (const issue of Object.values(readState(repo).issues)) {
    const f = issueFiles(repo, issue.number);
    snapshot[String(issue.number)] = {
      fixer: liveness(windowName(issue.number), f.ended),
      verifier: liveness(verifierWindowName(issue.number), f.verifyEnded),
      setup: issue.settledAt ? null : readSetupStage(f.stage),
    };
  }
  if (syncing || !holdsAutomation(repo)) return snapshot;
  syncing = true;
  // A long tick (a fetch on a bad network) must not look like a dead owner.
  const beat = setInterval(() => holdsAutomation(repo), BEAT_EVERY_MS);
  try {
    const maxRounds = repo.config.maxRounds ?? DEFAULT_MAX_ROUNDS;
    await recoverLostSessions(repo, windows);
    await recoverLostReviews(repo, windows);
    for (const issue of Object.values(readState(repo).issues)) {
      if (issue.settledAt) continue;
      // One issue that cannot be moved on is that issue's problem: the others, the reviews and the
      // waiting queue still get their turn. Without this it stopped the tick for everything after it.
      const key = `${repo.slug}#${issue.number}`;
      try {
        await advanceIssue(repo, issue, maxRounds);
        tickProblems.delete(key);
      } catch (e: unknown) {
        const text = `could not move on: ${e instanceof Error ? e.message : String(e)}`;
        if (tickProblems.get(key) !== text) logEvent(repo, { kind: "problem", issue: issue.number, text });
        tickProblems.set(key, text);
      }
    }
    await syncReviews(repo, windows).catch(() => {});
    logPrReviewVerdicts(repo);
    await closeFinishedPrReviews(repo, windows, Date.now()).catch(() => {});
    await syncFinder(repo, windows).then(
      () => {
        findProblem = null;
      },
      (e: unknown) => {
        // Said once: a failure that repeats every tick is one problem, not one every two seconds.
        const text = `find: ${e instanceof Error ? e.message : String(e)}`;
        if (text !== findProblem) logEvent(repo, { kind: "problem", text });
        findProblem = text;
      },
    );
    // Scheduler: start waiting issues, oldest first, while slots are free.
    const waiting = Object.values(readState(repo).issues)
      .filter((i) => i.pendingSkill && i.status === "queued" && !i.settledAt && !retryBlocker(i))
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    const skills = listSkills(repo);
    for (const issue of waiting) {
      if (workingCount(repo) >= maxSessions(repo)) break;
      const skill = skills.find((s) => s.name === issue.pendingSkill);
      if (!skill) {
        updateIssue(repo, issue.number, { pendingSkill: null, note: `unknown skill ${issue.pendingSkill}` });
        continue;
      }
      await startIssue(repo, issue.number, skill, { force: true }).catch((e: unknown) => {
        updateIssue(repo, issue.number, { pendingSkill: null, note: e instanceof Error ? e.message : String(e) });
      });
    }
  } finally {
    clearInterval(beat);
    syncing = false;
  }
  return snapshot;
};

/**
 * Types a message into the fixer's session (or resumes its ended one with it):
 * an answer to a blocked fixer, or more to do. The issue goes back to
 * `fixing`, so its next DONE is verified again.
 */
export const messageFixer = async (repo: RepoContext, number: number, message: string): Promise<void> => {
  const tracked = getIssue(repo, number);
  enforce(messageBlocker(tracked));
  await deliverToFixer(repo, tracked, message);
  updateIssue(repo, number, { status: "fixing", note: null, pendingSkill: null });
  logEvent(repo, { kind: "sent-back", issue: number, text: `message: ${message.slice(0, 120)}` });
};

/**
 * Approves a finished investigation: its report becomes the plan, and a fixer
 * starts with it (or waits for a slot). Returns how the fixer started.
 */
export const approvePlan = async (repo: RepoContext, number: number): Promise<StartResult> => {
  const issue = getIssue(repo, number);
  enforce(planBlocker(issue));
  const f = issueFiles(repo, number);
  if (!existsSync(f.report)) throw new Error(`#${number} has no report to approve`);
  const fix = listSkills(repo).find((s) => s.name === "fix");
  if (!fix) throw new Error("the fix skill is missing");
  // Copied: starting the fixer clears the report for its own.
  writeFileSync(f.plan, readFileSync(f.report, "utf8"));
  const result = await startIssue(repo, number, fix);
  logEvent(repo, { kind: "plan-approved", issue: number, text: `fixer ${result.outcome}` });
  return result;
};

/** Sends a finished investigation back to its session with the user's objection. No code is written. */
export const rejectPlan = async (repo: RepoContext, number: number, note: string): Promise<void> => {
  const issue = getIssue(repo, number);
  enforce(planBlocker(issue));
  if (!note.trim()) throw new Error("say what is wrong with the plan");
  if (!issue.fixerSessionId) throw new Error(`#${number} has no session to send this to`);
  rmSync(issueFiles(repo, number).plan, { force: true });
  await deliverToFixer(repo, issue, planRejectedMessage(note));
  updateIssue(repo, number, { status: "fixing", note: null, pendingSkill: null });
  logEvent(repo, { kind: "plan-rejected", issue: number, text: note.replace(/\s+/g, " ").trim().slice(0, 120) });
};

/**
 * Releases a parked issue: does again what stopped, once (src/park.ts says
 * what, per reason). Returns what it did, for the front end to show.
 */
export const releaseIssue = async (repo: RepoContext, number: number): Promise<string> => {
  const issue = getIssue(repo, number);
  enforce(releaseBlocker(issue));
  const park = issue.parked;
  if (!park) throw new Error(`#${number} is not parked`);
  const f = issueFiles(repo, number);
  const resumeFixer = async (message: string, patch: Partial<TrackedIssue> = {}): Promise<void> => {
    if (!issue.fixerSessionId) throw new Error(`#${number} has no fixer session to resume — start it again`);
    await deliverToFixer(repo, issue, message);
    updateIssue(repo, number, { status: "fixing", note: null, pendingSkill: null, ...patch });
  };
  let did: string;
  switch (park.code) {
    case "rounds":
      await sendBackToFixer(repo, issue, issue.note ?? "verifier found problems");
      did = `one more round: the verifier's findings went to the fixer (round ${issue.round + 1})`;
      break;
    case "no-verdict":
      await startVerifier(repo, number);
      did = "a fresh verifier started";
      break;
    case "session-lost":
      lost.forget(`issue:${number}`);
      if (park.was === "verifying") await startVerifier(repo, number);
      else await resumeFixer(interruptedMessage);
      did = park.was === "verifying" ? "a fresh verifier started" : "the fixer was resumed";
      break;
    case "cost": {
      // Another budget's worth on top of what is used, set before anything starts so the next tick doesn't park it again.
      const used = issueCost(repo, issue).total.usd;
      const more = repo.config.maxCost ?? issue.budget ?? used;
      const budget = used + more;
      costCheckedAt.delete(`${repo.slug}#${number}`);
      if (park.was === "verifying") {
        // Raised first so no tick parks the new verifier, and put back if it never starts.
        updateIssue(repo, number, { budget });
        try {
          await startVerifier(repo, number);
        } catch (e: unknown) {
          updateIssue(repo, number, { budget: issue.budget });
          throw e;
        }
      } else {
        await resumeFixer(budgetRaisedMessage, { budget });
      }
      did = `budget raised to about ${shortUsd(budget)}; ${park.was === "verifying" ? "a fresh verifier started" : "the fixer was resumed"}`;
      break;
    }
    case "setup": {
      const skill = listSkills(repo).find((s) => s.name === (issue.skill ?? "fix"));
      if (!skill) throw new Error(`#${number}: unknown skill ${issue.skill}`);
      // Claude never started, so there is no session to resume: a new one, after setup runs again.
      rmSync(f.setupDone, { force: true });
      updateIssue(repo, number, { fixerSessionId: null });
      await startIssue(repo, number, skill, { force: true });
      did = "setup runs again, then the fixer starts";
      break;
    }
    case "pr-rounds":
      updateIssue(repo, number, { parked: null, prRounds: 0, sentBackFor: null });
      did = "its PR may be sent back again";
      break;
    case "fixer-blocked":
      throw new Error(`#${number}'s fixer is waiting for an answer`);
  }
  logEvent(repo, { kind: "released", issue: number, text: `${PARK_LABEL[park.code]} — ${did}` });
  return did;
};

/** Verify again on demand (after you changed something in the worktree yourself). */
export const reverify = async (repo: RepoContext, number: number): Promise<void> => {
  enforce(reverifyBlocker(getIssue(repo, number)));
  const stat = await diffStat(repo, getIssue(repo, number).branch);
  if (!stat || stat.commits === 0) throw new Error(`#${number} has no commits to verify`);
  await startVerifier(repo, number);
};
