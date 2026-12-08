// `issues find`: a run reads the base branch and leaves drafts. One run per
// repo at a time, in its own detached checkout of the base's head:
//
//   finder session  → one file per finding
//   sceptic session → KEEP or DROP per finding (config `finder.check`)
//   collect         → the survivors become drafts (src/finder/drafts.ts)
//
// State is read from the run's files (the pr-review pattern); the automation
// tick moves a run on (`syncFinder`). Nothing here writes to GitHub: opening
// a draft is its own action (`openDraft`), asked for by the user.
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { baselineBlock, parseBaseline } from "../baseline";
import { claudeArgs, claudeCommand } from "../config";
import { logEvent } from "../events";
import { exec, execOrThrow, shellQuote } from "../exec";
import { createIssue, listOpenIssueTitles } from "../github";
import { hasFreeSlot } from "../launch";
import type { RepoContext } from "../repo";
import {
  cancelFindBlocker,
  decideDraftBlocker,
  enforce,
  findBlocker,
  openDraftBlocker,
  Refused,
  scheduledFindBlocker,
} from "../rules";
import { readState } from "../state";
import { killWindow, listWindows, openWindow } from "../tmux";
import type { Cost } from "../usage";
import { addCosts, costOf, sessionUsage, shortUsd } from "../usage";
import type { Draft } from "./drafts";
import {
  addDrafts,
  draftContent,
  finderDir,
  getDraft,
  knownFingerprints,
  knownList,
  markOpened,
  markRejected,
  pendingDrafts,
  readDrafts,
} from "./drafts";
import type { CheckVerdict, Dropped, Finding, Lens } from "./finding";
import {
  checkFindings,
  DEFAULT_LENSES,
  fingerprint,
  isLens,
  parseCheckVerdict,
  parseFinding,
  selectDrafts,
} from "./finding";
import { buildFinderPrompt, buildScepticPrompt, claimOf, FIND_SKILL } from "./prompts";

export const FINDER_WINDOW = "finder";
export const SCEPTIC_WINDOW = "finder-check";

export const DEFAULT_MAX_DRAFTS = 5;
export const DEFAULT_MAX_PENDING = 10;

export const maxDraftsOf = (repo: RepoContext): number => repo.config.finder?.maxDrafts ?? DEFAULT_MAX_DRAFTS;
export const maxPendingOf = (repo: RepoContext): number => repo.config.finder?.maxPending ?? DEFAULT_MAX_PENDING;

/** The lenses a run uses when none are named: config `finder.lenses`, else bugs and checks. */
export const lensesOf = (repo: RepoContext): Lens[] => {
  const named = (repo.config.finder?.lenses ?? []).filter(isLens);
  return named.length > 0 ? named : DEFAULT_LENSES;
};

export type RunSummary = {
  at: string;
  /** Ids of the drafts it left. */
  drafts: number[];
  dropped: Dropped[];
  malformed: { name: string; reason: string }[];
  /** The finder's own `BLOCKED` reason, or that it ended without a done line. */
  problem: string | null;
  /** Why the run was cut short (over its budget, cancelled). */
  stopped: string | null;
  scepticRan: boolean;
  /** Drafts it left that no sceptic confirmed. */
  unchecked: number;
};

type RunRecord = {
  id: string;
  headSha: string;
  lenses: Lens[];
  focus: string | null;
  sessionId: string;
  checkSessionId: string | null;
  startedAt: string;
  scheduled: boolean;
};

export type FindRun = RunRecord & {
  /** finding: the finder works; checking: the sceptic does; done: collected (or it never got going). */
  phase: "finding" | "checking" | "done";
  summary: RunSummary | null;
};

type RunFiles = {
  dir: string;
  record: string;
  prompt: string;
  script: string;
  findings: string;
  known: string;
  done: string;
  ended: string;
  stage: string;
  setupLog: string;
  /** The base's check results, copied here by the launch script, and the folder their logs are in. */
  baseline: string;
  baselineDir: string;
  claims: string;
  checkPrompt: string;
  checkScript: string;
  verdicts: string;
  checkStarted: string;
  checkDone: string;
  checkEnded: string;
  /** Why it was cut short; the next tick collects what there is. */
  stopped: string;
  /** A cancel is under way: the tick leaves this run alone. */
  cancelled: string;
  /** An empty folder: the session's `gh` looks for its login here and finds none. */
  ghNone: string;
  /** Written once the finder's window is open: before that, a missing window is not a lost session. */
  launched: string;
  collected: string;
  bin: string;
  hooks: string;
};

const runsDir = (repo: RepoContext): string => join(finderDir(repo), "runs");
export const finderWorktree = (repo: RepoContext): string => join(repo.worktreesDir, "finder");

/** Where a run keeps its files. Exported for the tests, which write a run by hand. */
export const runFiles = (repo: RepoContext, id: string): RunFiles => files(repo, id);

const files = (repo: RepoContext, id: string): RunFiles => {
  const dir = join(runsDir(repo), id);
  return {
    dir,
    record: join(dir, "record.json"),
    prompt: join(dir, "prompt.md"),
    script: join(dir, "run.zsh"),
    findings: join(dir, "findings"),
    known: join(dir, "known.md"),
    done: join(dir, "done"),
    ended: join(dir, "ended"),
    stage: join(dir, "stage"),
    setupLog: join(dir, "setup.log"),
    baseline: join(dir, "baseline"),
    baselineDir: join(dir, "baseline-dir"),
    claims: join(dir, "claims.md"),
    checkPrompt: join(dir, "check-prompt.md"),
    checkScript: join(dir, "check.zsh"),
    verdicts: join(dir, "verdicts"),
    checkStarted: join(dir, "check-started"),
    checkDone: join(dir, "check-done"),
    checkEnded: join(dir, "check-ended"),
    stopped: join(dir, "stopped"),
    cancelled: join(dir, "cancelled"),
    ghNone: join(dir, "gh-none"),
    launched: join(dir, "launched"),
    collected: join(dir, "collected.json"),
    bin: join(dir, "bin"),
    hooks: join(dir, "hooks"),
  };
};

const readIfExists = (file: string): string | null => (existsSync(file) ? readFileSync(file, "utf8") : null);

const runIds = (repo: RepoContext): string[] => {
  const dir = runsDir(repo);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => existsSync(join(dir, name, "record.json")))
    .sort();
};

const readRun = (repo: RepoContext, id: string): FindRun | null => {
  const f = files(repo, id);
  try {
    const record = JSON.parse(readFileSync(f.record, "utf8")) as RunRecord;
    const collected = readIfExists(f.collected);
    return {
      ...record,
      phase: collected ? "done" : existsSync(f.checkStarted) ? "checking" : "finding",
      summary: collected ? (JSON.parse(collected) as RunSummary) : null,
    };
  } catch {
    return null;
  }
};

/** The newest run, whatever its state; null before the first one. */
export const latestRun = (repo: RepoContext): FindRun | null => {
  const id = runIds(repo).at(-1);
  return id ? readRun(repo, id) : null;
};

/** The run that is going right now (it holds a session slot). */
export const activeRun = (repo: RepoContext): FindRun | null => {
  const run = latestRun(repo);
  return run && run.phase !== "done" ? run : null;
};

export const activeFindCount = (repo: RepoContext): number => (activeRun(repo) ? 1 : 0);

/** The tmux window of the run's session right now, to jump into. */
export const findWindow = (run: FindRun): string => (run.phase === "checking" ? SCEPTIC_WINDOW : FINDER_WINDOW);

/** What the run's sessions have used so far, from their transcripts. */
export const findCost = (repo: RepoContext, run: Pick<RunRecord, "sessionId" | "checkSessionId">): Cost =>
  addCosts(
    [run.sessionId, run.checkSessionId].flatMap((id) => {
      const usage = id ? sessionUsage(id) : null;
      return usage ? [costOf(usage, repo.config.prices)] : [];
    }),
  );

/** Whether a `find-issues` skill is installed where Claude Code finds it. */
const findSkillInstalled = (repo: RepoContext): boolean =>
  [
    join(repo.root, ".claude", "skills", FIND_SKILL),
    join(process.env.HOME ?? "", ".claude", "skills", FIND_SKILL),
  ].some((dir) => existsSync(join(dir, "SKILL.md")));

/** The base branch's head as the remote has it now (or the local branch, for a repo with no remote). */
export const baseHead = async (repo: RepoContext): Promise<string> => {
  await exec(["git", "fetch", "--quiet", "origin", repo.defaultBranch], repo.root);
  for (const ref of [`origin/${repo.defaultBranch}`, repo.defaultBranch]) {
    const r = await exec(["git", "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], repo.root);
    if (r.code === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  throw new Error(`could not find the head of ${repo.defaultBranch}`);
};

const READ_ONLY_GH = [
  "issue list",
  "issue view",
  "issue status",
  "pr list",
  "pr view",
  "pr diff",
  "pr checks",
  "pr status",
  "repo view",
  "run list",
  "run view",
  "release list",
  "release view",
  "search issues",
  "search prs",
  "search code",
];

/**
 * A `gh` that only reads, put first on a finder session's PATH. Sessions run
 * without permission prompts, so "do not write to GitHub" is also enforced
 * here. The session's shell may put other folders ahead of this one (a login
 * profile often does), so the real `gh` is logged out for the session as well
 * (an empty GH_CONFIG_DIR, no token variables): reached directly it can do
 * nothing, and only this wrapper gives a read the user's login back. It stops
 * accidents, not a session that sets out to undo it.
 */
const ghWrapper = (real: string | null, configDir: string | undefined): string => `#!/bin/zsh
# generated by issue-runner: a finder session only reads GitHub
case "$1 $2" in
  ${READ_ONLY_GH.map(shellQuote).join("|")})
    # The session's gh is logged out (an empty GH_CONFIG_DIR); a read gets the user's login back.
    ${configDir ? `export GH_CONFIG_DIR=${shellQuote(configDir)}` : "unset GH_CONFIG_DIR"}
    ${real ? `exec ${shellQuote(real)} "$@"` : 'echo "gh is not installed" >&2; exit 127'} ;;
esac
echo "issue-runner: \\"gh $1 $2\\" is not allowed in a finder session — it only reads" >&2
exit 1
`;

const PRE_PUSH = `#!/bin/sh
echo "issue-runner: a finder session does not push" >&2
exit 1
`;

const DIM = "\\e[38;2;138;143;152m";
const RESET = "\\e[0m";

type ScriptParams = {
  repo: RepoContext;
  f: RunFiles;
  role: "finder" | "sceptic";
  sessionId: string;
  promptFile: string;
  /** Run Claude at all: a run with only the `checks` lens has nothing for a session to do. */
  session: boolean;
  /** Run the base's checks before the session (the `checks` lens). */
  baseline: boolean;
};

/** Puts the read-only `gh` and the hook that refuses a push where the launch script points the session at them. */
export const writeGuards = (f: RunFiles, realGh: string | null, configDir: string | undefined): void => {
  mkdirSync(f.bin, { recursive: true });
  mkdirSync(f.hooks, { recursive: true });
  mkdirSync(f.ghNone, { recursive: true });
  writeFileSync(join(f.bin, "gh"), ghWrapper(realGh, configDir));
  chmodSync(join(f.bin, "gh"), 0o755);
  writeFileSync(join(f.hooks, "pre-push"), PRE_PUSH);
  chmodSync(join(f.hooks, "pre-push"), 0o755);
};

/** The zsh a finder or sceptic window runs. Exported for the tests, which run it with a fake agent. */
export const launcher = ({ repo, f, role, sessionId, promptFile, session, baseline }: ScriptParams): string => {
  const claude = claudeCommand(repo.config);
  const args = claudeArgs(repo.config).map(shellQuote).join(" ");
  const done = role === "finder" ? f.done : f.checkDone;
  const ended = role === "finder" ? f.ended : f.checkEnded;
  const log = shellQuote(f.setupLog);
  const copy = (repo.config.copyFiles ?? [])
    .map((file) => {
      const from = shellQuote(join(repo.root, file));
      const to = shellQuote(file);
      return `[[ -f ${from} && ! -e ${to} ]] && mkdir -p "$(dirname ${to})" && cp ${from} ${to} && print -r -- ${shellQuote(`  copied ${file}`)}`;
    })
    .join("\n");
  const setup = (repo.config.setup ?? [])
    .map(
      (cmd) =>
        `stage ${shellQuote(`setup: ${cmd}`)}\n` +
        `print -r -- ${shellQuote(`▸ ${cmd}`)} | tee -a ${log}\n` +
        `zsh -c ${shellQuote(cmd)} 2>&1 | tee -a ${log}\n` +
        `(( pipestatus[1] == 0 )) || { print -r -- ${shellQuote(`BLOCKED: setup failed: ${cmd}`)} > "$ISSUE_RUNNER_FIND_DONE"; rm -f "$ISSUE_RUNNER_STAGE"; touch ${shellQuote(ended)}; echo "setup failed"; exec zsh -i; }`,
    )
    .join("\n");
  // The finder prepares the checkout; the sceptic comes after it into the same one.
  const prepare =
    role === "finder"
      ? [
          copy,
          `: > ${log}`,
          setup,
          baseline ? baselineBlock(repo) : "",
          `if [[ -n "$ISSUE_RUNNER_BASELINE" && -f "$ISSUE_RUNNER_BASELINE" ]]; then`,
          `  cp "$ISSUE_RUNNER_BASELINE" ${shellQuote(f.baseline)}`,
          `  print -r -- "\${ISSUE_RUNNER_BASELINE:h}" > ${shellQuote(f.baselineDir)}`,
          "else",
          // The base could not be checked: the session is not pointed at a file that is not there.
          "  unset ISSUE_RUNNER_BASELINE",
          "fi",
        ].join("\n")
      : [
          // The checkout was cleaned for the sceptic: copied files that git does not ignore are put back.
          copy,
          `[[ -f ${shellQuote(f.baseline)} ]] && export ISSUE_RUNNER_BASELINE=${shellQuote(f.baseline)}`,
        ].join("\n");
  const run = session
    ? `${shellQuote(claude)} ${args} --session-id ${sessionId} "$(cat ${shellQuote(promptFile)})"`
    : `echo "nothing for a session to look at: only the checks lens"; echo DONE > "$ISSUE_RUNNER_FIND_DONE"`;
  return `#!/bin/zsh
# generated by issue-runner: ${role} of a find run on ${repo.slug}
cd ${shellQuote(finderWorktree(repo))} || exit 1
export PATH=${shellQuote(process.env.PATH ?? "")}
export ISSUE_RUNNER_SESSION=${role === "finder" ? "finder" : "finder-check"}
export ISSUE_RUNNER_FINDINGS=${shellQuote(f.findings)}
export ISSUE_RUNNER_VERDICTS=${shellQuote(f.verdicts)}
export ISSUE_RUNNER_KNOWN=${shellQuote(f.known)}
export ISSUE_RUNNER_FIND_DONE=${shellQuote(done)}
export ISSUE_RUNNER_STAGE=${shellQuote(f.stage)}
unset ISSUE_RUNNER_BASELINE
stage() { printf '%s\\t%s\\n' "$1" "$(date +%s)" > "$ISSUE_RUNNER_STAGE"; }
echo "\\e[38;2;94;106;210m◆${RESET} issue-runner · \\e[1m${repo.slug}${RESET} · ${role}"
echo "${DIM}detach with ctrl-b d — the session keeps running${RESET}"
${prepare}
rm -f "$ISSUE_RUNNER_STAGE"
# From here on the session only reads: a gh that refuses writes, and no push.
export PATH=${shellQuote(f.bin)}:"$PATH"
export GH_CONFIG_DIR=${shellQuote(f.ghNone)}
unset GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=${shellQuote(f.hooks)}
${run}
touch ${shellQuote(ended)}
echo
exec zsh -i
`;
};

const removeWorktree = async (repo: RepoContext): Promise<void> => {
  const wt = finderWorktree(repo);
  if (existsSync(wt)) await exec(["git", "worktree", "remove", "--force", wt], repo.root);
  await exec(["git", "worktree", "prune"], repo.root);
};

const closeSessions = async (repo: RepoContext): Promise<void> => {
  await killWindow(repo.tmuxSession, FINDER_WINDOW);
  await killWindow(repo.tmuxSession, SCEPTIC_WINDOW);
};

const KEEP_RUNS = 20;

const pruneRuns = (repo: RepoContext): void => {
  for (const id of runIds(repo).slice(0, -KEEP_RUNS)) rmSync(join(runsDir(repo), id), { recursive: true, force: true });
};

/** `20261208T153012-1a2b`: sorts by time, and two runs in one second still differ. */
const newRunId = (): string =>
  `${new Date()
    .toISOString()
    .replace(/[-:]|\.\d+Z$/g, "")
    .replace("Z", "")}-${randomUUID().slice(0, 4)}`;

export type FindOptions = { lenses?: Lens[]; focus?: string | null; scheduled?: boolean };

const blockerNow = (repo: RepoContext): ReturnType<typeof findBlocker> =>
  findBlocker({
    running: activeRun(repo) !== null,
    freeSlot: hasFreeSlot(repo),
    pending: pendingDrafts(repo).length,
    maxPending: maxPendingOf(repo),
  });

/** Why a run would be refused right now (null: it may start), for a front end to say before asking. */
export const findRefusal = (repo: RepoContext): ReturnType<typeof findBlocker> => blockerNow(repo);

/** A start that died holding the lock stops blocking others after this long. */
const START_LOCK_STALE_MS = 10 * 60_000;

/**
 * One start at a time, across processes: two that both saw "no run going"
 * would each remove the other's checkout. The lock is a file made in one
 * step; whoever makes it starts, the other is refused. Returns its release.
 */
const claimStart = (repo: RepoContext): (() => void) => {
  const lock = join(finderDir(repo), "start.lock");
  mkdirSync(finderDir(repo), { recursive: true });
  const take = (): void => writeFileSync(lock, `${process.pid}\n`, { flag: "wx" });
  try {
    take();
  } catch {
    const stale = existsSync(lock) && Date.now() - statSync(lock).mtimeMs > START_LOCK_STALE_MS;
    if (!stale) throw new Refused({ code: "find-running", reason: "a find run is being started right now" });
    rmSync(lock, { force: true });
    take();
  }
  return () => rmSync(lock, { force: true });
};

/** Starts a run on the base branch's head. Returns it as started. */
export const startFind = async (repo: RepoContext, options: FindOptions = {}): Promise<FindRun> => {
  enforce(blockerNow(repo));
  const release = claimStart(repo);
  try {
    return await startClaimed(repo, options);
  } finally {
    release();
  }
};

const startClaimed = async (repo: RepoContext, options: FindOptions): Promise<FindRun> => {
  const lenses = options.lenses && options.lenses.length > 0 ? options.lenses : lensesOf(repo);
  const focus = options.focus?.replace(/\s+/g, " ").trim() || null;
  const headSha = await baseHead(repo);
  // Asked again now that the start is ours alone: a run may have started while this one waited.
  enforce(blockerNow(repo));
  const id = newRunId();
  const f = files(repo, id);
  mkdirSync(f.findings, { recursive: true });
  mkdirSync(f.verdicts, { recursive: true });
  const record: RunRecord = {
    id,
    headSha,
    lenses,
    focus,
    sessionId: randomUUID(),
    checkSessionId: null,
    startedAt: new Date().toISOString(),
    scheduled: !!options.scheduled,
  };
  // The record goes first, so the run holds its slot from the moment it starts.
  writeAtomic(f.record, `${JSON.stringify(record, null, 2)}\n`);
  try {
    await closeSessions(repo);
    await removeWorktree(repo);
    // No hooks: a repo's post-checkout may do work a read-only checkout doesn't need.
    await execOrThrow(
      ["git", "-c", "core.hooksPath=/dev/null", "worktree", "add", "--detach", finderWorktree(repo), headSha],
      repo.root,
    );
    const issues = await listOpenIssueTitles(repo).catch(() => null);
    writeFileSync(f.known, knownList({ issues, drafts: readDrafts(repo) }));
    writeGuards(f, Bun.which("gh"), process.env.GH_CONFIG_DIR);
    const session = lenses.some((l) => l !== "checks");
    writeFileSync(
      f.prompt,
      buildFinderPrompt({
        repo,
        headSha,
        lenses,
        focus,
        max: maxDraftsOf(repo),
        skill: findSkillInstalled(repo),
      }),
    );
    writeFileSync(
      f.script,
      launcher({
        repo,
        f,
        role: "finder",
        sessionId: record.sessionId,
        promptFile: f.prompt,
        session,
        baseline: lenses.includes("checks"),
      }),
    );
    await openWindow(repo.tmuxSession, FINDER_WINDOW, finderWorktree(repo), f.script);
    writeFileSync(f.launched, "");
    logEvent(repo, {
      kind: "find-started",
      text: `${lenses.join(", ")} at ${headSha.slice(0, 7)}${focus ? ` · ${focus.slice(0, 80)}` : ""}${record.scheduled ? " · scheduled" : ""}`,
    });
  } catch (e: unknown) {
    // It never got going: no run to show, no slot held, no half-made checkout left behind.
    await closeSessions(repo);
    rmSync(f.dir, { recursive: true, force: true });
    await removeWorktree(repo).catch(() => {});
    throw e;
  }
  return { ...record, phase: "finding", summary: null };
};

/** Whole or not at all: another process reads these files while a run goes. */
const writeAtomic = (file: string, text: string): void => {
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
};

/** The run is over, or a cancel is under way: nobody else may finish it. */
const finishedOrCancelled = (f: RunFiles): boolean => existsSync(f.collected) || existsSync(f.cancelled);

/**
 * Ends the run, once: the summary is put in place in one step that fails when
 * it is already there. Null when someone else (a cancel, the tick) ended it first.
 */
const writeSummary = (f: RunFiles, summary: Omit<RunSummary, "at">): RunSummary | null => {
  const full: RunSummary = { at: new Date().toISOString(), ...summary };
  const tmp = `${f.collected}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(full, null, 2)}\n`);
  try {
    linkSync(tmp, f.collected);
    return full;
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return null;
    // No hard links here (some network and removable disks): made in one step another way.
    // Without this the run could never end, and would hold its slot for ever.
    try {
      writeFileSync(f.collected, `${JSON.stringify(full, null, 2)}\n`, { flag: "wx" });
      return full;
    } catch {
      return null;
    }
  } finally {
    rmSync(tmp, { force: true });
  }
};

const EMPTY_SUMMARY = {
  drafts: [],
  dropped: [],
  malformed: [],
  problem: null,
  stopped: null,
  scepticRan: false,
  unchecked: 0,
};

/** The findings a session wrote, parsed; a file that does not parse is listed with why. */
const sessionFindings = (f: RunFiles): { findings: Finding[]; malformed: { name: string; reason: string }[] } => {
  const findings: Finding[] = [];
  const malformed: { name: string; reason: string }[] = [];
  if (!existsSync(f.findings)) return { findings, malformed };
  for (const file of readdirSync(f.findings).sort()) {
    if (!file.endsWith(".md")) continue;
    const name = basename(file, ".md");
    let text: string;
    try {
      text = readFileSync(join(f.findings, file), "utf8");
    } catch {
      // A folder named like a finding, or a file that cannot be read: one bad entry, not a run that cannot go on.
      malformed.push({ name, reason: "could not be read" });
      continue;
    }
    const parsed = parseFinding(name, text);
    if (!parsed.ok) malformed.push({ name, reason: parsed.reason });
    else if (parsed.finding.lens === "checks") {
      malformed.push({ name, reason: "a failing check is reported by issue-runner itself" });
    } else findings.push(parsed.finding);
  }
  return { findings, malformed };
};

/** The failing checks of the base as findings (the `checks` lens). */
const baseCheckFindings = (f: RunFiles, lenses: Lens[]): Finding[] => {
  if (!lenses.includes("checks")) return [];
  const results = readIfExists(f.baseline);
  if (!results) return [];
  const dir = readIfExists(f.baselineDir)?.trim();
  return checkFindings(parseBaseline(results), (n) => (dir ? readIfExists(join(dir, `check-${n}.log`)) : null));
};

/** The finder's own word on how it went: null when it said DONE. */
const finderProblem = (f: RunFiles): string | null => {
  const line = readIfExists(f.done)?.trim().split("\n")[0] ?? null;
  if (line === null) return "the finder ended without a done line — what it had written was still judged";
  return /^BLOCKED/i.test(line) ? line.replace(/^BLOCKED:?\s*/i, "") || "the finder was blocked" : null;
};

const describe = (s: RunSummary): string =>
  [
    `${s.drafts.length} draft${s.drafts.length === 1 ? "" : "s"}`,
    ...(["sceptic", "no-verdict", "duplicate", "cap"] as const).flatMap((why) => {
      const n = s.dropped.filter((d) => d.why === why).length;
      const label = {
        sceptic: "dropped by the sceptic",
        "no-verdict": "without a verdict",
        duplicate: "already known",
        cap: "over the limit",
      }[why];
      return n > 0 ? [`${n} ${label}`] : [];
    }),
    ...(s.malformed.length > 0 ? [`${s.malformed.length} malformed`] : []),
    ...(s.unchecked > 0 ? [`${s.unchecked} not checked by a sceptic`] : []),
    ...(s.stopped ? [s.stopped] : []),
  ].join(" · ");

/** Why the `checks` lens has nothing to say although the repo has checks: they never ran on the base. */
const baselineProblem = (repo: RepoContext, f: RunFiles, lenses: Lens[]): string | null =>
  lenses.includes("checks") && (repo.config.checks ?? []).length > 0 && !existsSync(f.baseline)
    ? "the checks could not be run on the base commit, so the checks lens reported nothing — its window, or baseline/*/setup.log, says why"
    : null;

/**
 * Ends the run: its sessions and checkout go, its surviving findings become
 * drafts. The sessions go first and nothing is awaited between looking
 * whether the run is still ours to end and writing its summary, so a cancel
 * or a new start cannot land in the middle.
 */
const collect = async (repo: RepoContext, run: FindRun, scepticRan: boolean, keepUnjudged = false): Promise<void> => {
  const f = files(repo, run.id);
  await closeSessions(repo);
  await removeWorktree(repo).catch(() => {});
  if (finishedOrCancelled(f)) return;
  const { findings, malformed } = sessionFindings(f);
  const verdicts: Record<string, CheckVerdict | null> | null = scepticRan
    ? Object.fromEntries(
        findings.map((x) => {
          const text = readIfExists(join(f.verdicts, x.name)) ?? readIfExists(join(f.verdicts, `${x.name}.md`));
          return [x.name, text === null ? null : parseCheckVerdict(text)];
        }),
      )
    : null;
  const { keep, dropped } = selectDrafts({
    findings: [...baseCheckFindings(f, run.lenses), ...findings],
    // Not this run's own drafts: collecting a second time (after a crash half way) keeps the same ones.
    known: knownFingerprints(repo, run.id),
    verdicts,
    max: maxDraftsOf(repo),
    keepUnjudged,
  });
  const drafts = addDrafts(repo, run.id, keep, (x) => verdicts?.[x.name]?.keep === true);
  const stopped = readIfExists(f.stopped)?.trim() || null;
  const summary = writeSummary(f, {
    drafts: drafts.map((d) => d.id),
    dropped,
    malformed,
    // A run that was cut short says why once, as `stopped`.
    problem: stopped ? null : (finderProblem(f) ?? baselineProblem(repo, f, run.lenses)),
    stopped,
    scepticRan,
    unchecked: drafts.filter((d) => !d.checked).length,
  });
  if (!summary) return;
  logEvent(repo, { kind: "find-finished", text: describe(summary) });
  if (summary.problem) logEvent(repo, { kind: "problem", text: `find: ${summary.problem}` });
  try {
    pruneRuns(repo);
  } catch {
    // Old runs that will not go away are not this run's problem.
  }
};

const startSceptic = async (repo: RepoContext, run: FindRun, findings: Finding[]): Promise<void> => {
  const f = files(repo, run.id);
  const sessionId = randomUUID();
  const { phase: _phase, summary: _summary, ...record } = run;
  // The finder may have left changes behind: the sceptic judges the code as it is on the base.
  const wt = finderWorktree(repo);
  await execOrThrow(["git", "-c", "core.hooksPath=/dev/null", "checkout", "-q", "-f", "--detach", run.headSha], wt);
  await execOrThrow(["git", "clean", "-fdq"], wt);
  writeAtomic(f.record, `${JSON.stringify({ ...record, checkSessionId: sessionId }, null, 2)}\n`);
  writeFileSync(f.claims, `# Claims to check\n\n${findings.map(claimOf).join("\n")}`);
  writeFileSync(
    f.checkPrompt,
    buildScepticPrompt({ repo, headSha: run.headSha, claimsFile: f.claims, names: findings.map((x) => x.name) }),
  );
  writeFileSync(
    f.checkScript,
    launcher({ repo, f, role: "sceptic", sessionId, promptFile: f.checkPrompt, session: true, baseline: false }),
  );
  // A cancel came in while the checkout was being reset: no sceptic for a run that is over.
  if (finishedOrCancelled(f)) return;
  writeFileSync(f.checkStarted, "");
  await openWindow(repo.tmuxSession, SCEPTIC_WINDOW, finderWorktree(repo), f.checkScript);
  if (finishedOrCancelled(f)) await killWindow(repo.tmuxSession, SCEPTIC_WINDOW);
};

/** A window that was just opened may not be listed yet: only after this long is a missing one gone. */
const GONE_AFTER_MS = 20_000;
/** A run whose start died before its window opened stops holding its slot after this long. */
const NEVER_LAUNCHED_AFTER_MS = 10 * 60_000;
const COST_CHECK_EVERY_MS = 30_000;
const costCheckedAt = new Map<string, number>();

const ageOf = (file: string, now: number): number => (existsSync(file) ? now - statSync(file).mtimeMs : 0);

/**
 * One tick for the run that is going (the automation holder calls it): stops
 * it over its budget, hands the finder's findings to the sceptic, and
 * collects when the last session is done or gone.
 */
export const syncFinder = async (repo: RepoContext, windows: Set<string>): Promise<void> => {
  const run = activeRun(repo);
  if (!run) return;
  const f = files(repo, run.id);
  const now = Date.now();
  if (existsSync(f.cancelled)) {
    // A cancel that died half way: finish it, so the run stops holding its slot.
    if (ageOf(f.cancelled, now) > GONE_AFTER_MS) await finishCancel(repo, f);
    return;
  }
  // Once a run is ready to be moved on, moving it on must end it even when that fails:
  // a run that throws on every tick would hold its slot for ever.
  const endOrFail = async (work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (e: unknown) {
      if (finishedOrCancelled(f)) return;
      await closeSessions(repo);
      await removeWorktree(repo).catch(() => {});
      const problem = `its findings could not be collected: ${e instanceof Error ? e.message : String(e)}`;
      if (writeSummary(f, { ...EMPTY_SUMMARY, problem })) logEvent(repo, { kind: "problem", text: `find: ${problem}` });
    }
  };
  const gone = async (name: string, since: string): Promise<boolean> => {
    if (windows.has(name) || ageOf(since, now) < GONE_AFTER_MS) return false;
    return !(await listWindows(repo.tmuxSession)).has(name);
  };
  const budget = repo.config.finder?.maxCost;
  if (budget !== undefined && !existsSync(f.stopped) && now - (costCheckedAt.get(run.id) ?? 0) >= COST_CHECK_EVERY_MS) {
    costCheckedAt.set(run.id, now);
    const used = findCost(repo, run).usd;
    // A session that already wrote its line is done: what it found is read, not cut short.
    const finished = existsSync(run.phase === "finding" ? f.done : f.checkDone);
    if (used >= budget && !finished) {
      await closeSessions(repo);
      writeFileSync(f.stopped, `stopped over its budget: about ${shortUsd(used)} of ${shortUsd(budget)}\n`);
    }
  }
  const stopped = existsSync(f.stopped);
  if (run.phase === "finding") {
    const lost = existsSync(f.launched)
      ? await gone(FINDER_WINDOW, f.launched)
      : ageOf(f.record, now) > NEVER_LAUNCHED_AFTER_MS;
    if (!(stopped || existsSync(f.done) || existsSync(f.ended) || lost)) return;
    await endOrFail(async () => {
      await killWindow(repo.tmuxSession, FINDER_WINDOW);
      // What is word for word already known is dropped at collection anyway: not worth the sceptic's time.
      const known = knownFingerprints(repo);
      const findings = sessionFindings(f).findings.filter((x) => !known.has(fingerprint(x)));
      const sceptic = repo.config.finder?.check !== false && findings.length > 0 && !stopped;
      if (!sceptic) return collect(repo, run, false);
      try {
        await startSceptic(repo, run, findings);
      } catch (e: unknown) {
        // Cancelled meanwhile (its checkout was taken away): the cancel ends the run, not this.
        if (finishedOrCancelled(f)) return;
        writeFileSync(f.stopped, `the sceptic could not start: ${e instanceof Error ? e.message : String(e)}\n`);
        await collect(repo, run, false);
      }
    });
    return;
  }
  if (
    !(stopped || existsSync(f.checkDone) || existsSync(f.checkEnded) || (await gone(SCEPTIC_WINDOW, f.checkStarted)))
  ) {
    return;
  }
  // Cut short over its budget: what the sceptic had not judged yet is kept, as unchecked.
  await endOrFail(() => collect(repo, run, true, stopped));
};

/** Ends a cancelled run. False when it had already ended (the tick collected it first). */
const finishCancel = async (repo: RepoContext, f: RunFiles): Promise<boolean> => {
  await closeSessions(repo);
  const summary = writeSummary(f, { ...EMPTY_SUMMARY, stopped: "cancelled" });
  // Again: the tick may have been opening the sceptic's window while the first pass ran.
  await closeSessions(repo);
  await removeWorktree(repo).catch(() => {});
  if (summary) logEvent(repo, { kind: "find-finished", text: "cancelled — nothing kept" });
  return summary !== null;
};

/** Stops the run that is going and throws its findings away. */
export const cancelFind = async (repo: RepoContext): Promise<void> => {
  const run = activeRun(repo);
  enforce(cancelFindBlocker(run !== null));
  if (!run) return;
  const f = files(repo, run.id);
  // The marker first, before anything is awaited: from here the tick leaves the run alone.
  writeFileSync(f.cancelled, "");
  if (!(await finishCancel(repo, f))) {
    throw new Refused({ code: "find-not-running", reason: "the find run had just finished — its drafts are in" });
  }
};

// ── Drafts ─────────────────────────────────────────────────────────────────

/** Rejects a draft: it stays on disk as something the next run must not report again. */
export const rejectDraft = (repo: RepoContext, id: number, note: string): Draft => {
  const draft = getDraft(repo, id);
  enforce(decideDraftBlocker(draft));
  const next = markRejected(repo, draft, note);
  logEvent(repo, {
    kind: "draft-rejected",
    text: `draft ${id}: ${draft.title.slice(0, 80)}${next.rejectedNote ? ` — ${next.rejectedNote.slice(0, 80)}` : ""}`,
  });
  return next;
};

/** What opening the draft would send, after the rules: for a front end to show before it asks. */
export const draftToOpen = (
  repo: RepoContext,
  id: number,
  allowPublic: boolean,
): { draft: Draft; title: string; body: string } => {
  const draft = getDraft(repo, id);
  const content = draftContent(repo, id);
  enforce(openDraftBlocker(draft, { allowPublic, repoPrivate: !!repo.isPrivate, readable: content !== null }));
  if (!content) throw new Error(`draft ${id} has no title or body`);
  return { draft, ...content };
};

type Shown = { title: string; body: string };

/**
 * Opens the draft as a GitHub issue, as the user. The caller asked first, and
 * passes what it showed: a draft edited since then is not sent unseen.
 */
export const openDraft = async (repo: RepoContext, id: number, allowPublic: boolean, shown?: Shown): Promise<Draft> => {
  const { draft, title, body } = draftToOpen(repo, id, allowPublic);
  if (shown && (shown.title !== title || shown.body !== body)) {
    throw new Refused({ code: "draft-changed", reason: `draft ${id} changed while you were asked — look at it again` });
  }
  // The body goes from a file with the title line taken off.
  const bodyFile = join(finderDir(repo), "drafts", `${id}.body.md`);
  writeFileSync(bodyFile, `${body}\n`);
  try {
    const url = await createIssue(repo, { title, bodyFile, labels: repo.config.finder?.labels ?? [] });
    const number = Number(/\/issues\/(\d+)/.exec(url)?.[1]);
    // gh said it worked: the draft is opened even when its answer is not a URL this can read,
    // or a second try would open the same issue twice.
    const known = Number.isInteger(number) && number > 0;
    const next = markOpened(repo, draft, known ? { number, url } : null);
    logEvent(repo, {
      kind: "draft-opened",
      ...(known ? { issue: number } : {}),
      text: `draft ${id}: ${title.slice(0, 100)}${known ? "" : ` — gh answered: ${url.slice(0, 80)}`}`,
    });
    return next;
  } finally {
    rmSync(bodyFile, { force: true });
  }
};

// ── On a schedule ──────────────────────────────────────────────────────────

type Schedule = { shaCheckedAt?: string; failedAt?: string; failure?: string };

const scheduleFile = (repo: RepoContext): string => join(finderDir(repo), "schedule.json");

const readSchedule = (repo: RepoContext): Schedule => {
  try {
    return JSON.parse(readFileSync(scheduleFile(repo), "utf8")) as Schedule;
  } catch {
    return {};
  }
};

const writeSchedule = (repo: RepoContext, schedule: Schedule): void => {
  mkdirSync(finderDir(repo), { recursive: true });
  writeFileSync(scheduleFile(repo), `${JSON.stringify(schedule)}\n`);
};

/** How often a due run looks whether the base moved (a fetch). */
const SHA_CHECK_EVERY_MS = 15 * 60_000;

/**
 * Config `finder.every` (hours): the automation starts a run by itself when
 * the last one is that old, the base has moved since, the user is not behind
 * on drafts and no issue is waiting for the slot. A failure is said once and
 * tried again after the next interval.
 */
export const scheduledFind = async (repo: RepoContext): Promise<void> => {
  const every = repo.config.finder?.every;
  if (!every || every <= 0) return;
  const last = latestRun(repo);
  const schedule = readSchedule(repo);
  const now = Date.now();
  const refusal = scheduledFindBlocker({
    everyHours: every,
    now,
    lastStartedAt: last ? Date.parse(last.startedAt) : null,
    lastFailedAt: schedule.failedAt ? Date.parse(schedule.failedAt) : null,
    running: last !== null && last.phase !== "done",
    pending: pendingDrafts(repo).length,
    maxPending: maxPendingOf(repo),
    freeSlot: hasFreeSlot(repo),
    waiting: Object.values(readState(repo).issues).some((i) => i.pendingSkill && i.status === "queued" && !i.settledAt),
  });
  if (refusal) return;
  if (last && schedule.shaCheckedAt && now - Date.parse(schedule.shaCheckedAt) < SHA_CHECK_EVERY_MS) return;
  try {
    const head = await baseHead(repo);
    if (last && head === last.headSha) {
      writeSchedule(repo, { ...schedule, shaCheckedAt: new Date(now).toISOString() });
      return;
    }
    await startFind(repo, { scheduled: true });
    writeSchedule(repo, {});
  } catch (e: unknown) {
    // Someone else is starting a run right now: not a failure, and no reason to wait a whole interval.
    if (e instanceof Refused && e.code === "find-running") return;
    const failure = e instanceof Error ? e.message : String(e);
    if (schedule.failure !== failure) logEvent(repo, { kind: "problem", text: `scheduled find: ${failure}` });
    writeSchedule(repo, { failedAt: new Date(now).toISOString(), failure });
  }
};
