import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logEvent } from "./events";
import { exec } from "./exec";
import { commitSubjects, diffStat, pushBranch, removeWorktreeAndBranch, unpushedCount } from "./git";
import { createPullRequest, listRunnerPullRequests } from "./github";
import { issueFiles } from "./launch";
import { holdsAutomation } from "./lock";
import type { RepoContext } from "./repo";
import { removeReview } from "./review/review";
import { autoSettleDue, enforce, openPrBlocker, pushBlocker } from "./rules";
import type { TrackedIssue } from "./state";
import { getIssue, readState, removeIssue, updateIssue, writeState } from "./state";
import { killWindow, verifierWindowName, windowName } from "./tmux";

const stopSessions = async (repo: RepoContext, number: number): Promise<void> => {
  await killWindow(repo.tmuxSession, windowName(number));
  await killWindow(repo.tmuxSession, verifierWindowName(number));
};

/**
 * Throws the work away: stops the sessions, removes the worktree and local
 * branch, stops tracking. The prompt and reports are kept under
 * archive/discarded. A pushed branch or open PR on GitHub is left alone.
 */
export const discardIssue = async (repo: RepoContext, number: number): Promise<void> => {
  const issue = getIssue(repo, number);
  await stopSessions(repo, number);
  await removeReview(repo, number);
  await removeWorktreeAndBranch(repo, issue.worktree, issue.branch);
  const f = issueFiles(repo, number);
  if (existsSync(f.dir)) {
    const dest = join(repo.home, "archive", "discarded", `${number}-${Date.now()}`);
    mkdirSync(dest, { recursive: true });
    cpSync(f.dir, dest, { recursive: true });
    writeFileSync(join(dest, "record.json"), `${JSON.stringify(issue, null, 2)}\n`);
    rmSync(f.dir, { recursive: true, force: true });
  }
  removeIssue(repo, number);
};

export type SettleReturnType = { removedWorktree: boolean };

/**
 * Hides a finished issue from the Sessions list. Its record, prompt, reports
 * and session ids stay. Its sessions are stopped; the worktree and local
 * branch are removed only when nothing in them is unmerged (PR merged, or no
 * commits), so unmerged work is never lost.
 */
export const settleIssue = async (repo: RepoContext, number: number): Promise<SettleReturnType> => {
  const issue = getIssue(repo, number);
  await stopSessions(repo, number);
  await removeReview(repo, number, { keepFiles: true });
  const stat = await diffStat(repo, issue.branch);
  const safe = issue.pr?.state === "MERGED" || !stat || stat.commits === 0;
  if (safe) await removeWorktreeAndBranch(repo, issue.worktree, issue.branch);
  updateIssue(repo, number, { settledAt: new Date().toISOString(), pendingSkill: null });
  return { removedWorktree: safe };
};

export const unsettleIssue = (repo: RepoContext, number: number): void => {
  const merged = getIssue(repo, number).pr?.state === "MERGED";
  updateIssue(repo, number, { settledAt: null, ...(merged ? { keepAfterMerge: true } : {}) });
};

/** Work in the worktree its PR never got: uncommitted changes, or commits not pushed. */
const hasLocalWork = async (repo: RepoContext, issue: TrackedIssue): Promise<boolean> => {
  if (existsSync(issue.worktree)) {
    const status = await exec(["git", "status", "--porcelain"], issue.worktree);
    if (status.code !== 0 || status.stdout.trim() !== "") return true;
  }
  const ahead = await unpushedCount(repo, issue.branch);
  return ahead === null ? (await diffStat(repo, issue.branch))?.commits !== 0 : ahead > 0;
};

/**
 * Settles every issue whose PR merged (`autoSettleDue`): closes its sessions,
 * removes the worktree and local branch. One with local work the PR never got
 * is left as it is, for you to look at.
 */
export const autoSettleMerged = async (repo: RepoContext): Promise<void> => {
  for (const issue of Object.values(readState(repo).issues)) {
    if (!autoSettleDue(issue)) continue;
    if (await hasLocalWork(repo, issue)) continue;
    await settleIssue(repo, issue.number).catch((e: unknown) => {
      logEvent(repo, {
        kind: "problem",
        issue: issue.number,
        text: `couldn't settle after merge: ${e instanceof Error ? e.message : String(e)}`,
      });
    });
  }
};

const prTitle = async (repo: RepoContext, issue: TrackedIssue): Promise<string> => {
  const subjects = await commitSubjects(repo, issue.branch);
  return subjects.length === 1 && subjects[0] ? subjects[0] : issue.title;
};

const prBody = (repo: RepoContext, issue: TrackedIssue): string => {
  const f = issueFiles(repo, issue.number);
  const read = (file: string): string | null => (existsSync(file) ? readFileSync(file, "utf8").trim() : null);
  const report = read(f.report);
  const verify = read(f.verifyReport);
  return [
    report ?? `Fix for #${issue.number}.`,
    verify
      ? `\n<details><summary>Independent verification (${issue.verdict === "pass" ? "passed" : "see findings"})</summary>\n\n${verify}\n\n</details>`
      : "",
    `\nFixes #${issue.number}`,
  ].join("\n");
};

/** Pushes the branch and opens a PR — ready when verified, draft otherwise. */
export const openPullRequest = async (repo: RepoContext, number: number): Promise<string> => {
  const issue = getIssue(repo, number);
  if (issue.pr && issue.pr.state !== "CLOSED") return issue.pr.url;
  enforce(openPrBlocker(issue));
  const stat = await diffStat(repo, issue.branch);
  if (!stat || stat.commits === 0) throw new Error(`#${number} has no commits to open a PR with`);
  if (!existsSync(issue.worktree)) throw new Error(`#${number}'s worktree is gone`);
  await pushBranch(issue.worktree, issue.branch);
  const f = issueFiles(repo, number);
  writeFileSync(f.prBody, prBody(repo, issue));
  const url = await createPullRequest(repo, {
    base: repo.defaultBranch,
    head: issue.branch,
    title: await prTitle(repo, issue),
    bodyFile: f.prBody,
    draft: issue.status !== "verified",
  });
  await refreshPullRequests(repo);
  return url;
};

/**
 * Config `closeWindows`: a fixer whose PR is open and verified has nothing
 * left to do until something is sent back. Its window is closed once per
 * verification (the marker names the verifier session), so a window you open
 * again to work in by hand is left alone.
 */
const closeIdleFixerWindows = async (repo: RepoContext): Promise<void> => {
  for (const issue of Object.values(readState(repo).issues)) {
    if (issue.pr?.state !== "OPEN" || issue.status !== "verified" || issue.settledAt) continue;
    const marker = join(issueFiles(repo, issue.number).dir, "fixer-window-closed");
    const key = `${issue.pr.number}:${issue.verifierSessionId ?? ""}`;
    if (existsSync(marker) && readFileSync(marker, "utf8").trim() === key) continue;
    await killWindow(repo.tmuxSession, windowName(issue.number));
    writeFileSync(marker, `${key}\n`);
  }
};

/** Pulls PR state (open/draft/merged/closed + checks) for every tracked branch, including PRs opened by hand. */
export const refreshPullRequests = async (repo: RepoContext): Promise<void> => {
  const prs = await listRunnerPullRequests(repo);
  const state = readState(repo);
  let changed = false;
  for (const issue of Object.values(state.issues)) {
    const pr = prs.get(issue.branch) ?? null;
    if (!pr) continue;
    if (JSON.stringify(pr) !== JSON.stringify(issue.pr)) {
      issue.pr = pr;
      changed = true;
    }
  }
  if (changed) writeState(repo, state);
  // Only the process running the automation acts; the others just show.
  if (holdsAutomation(repo)) {
    await autoSettleMerged(repo);
    // Imported here, not at the top: pr-auto needs this module's pushToPullRequest.
    const { autoPrLoop } = await import("./pr-review/pr-auto");
    await autoPrLoop(repo);
    const { startLabelled } = await import("./label-start");
    await startLabelled(repo).catch(() => {});
    const { scheduledFind } = await import("./finder/finder");
    await scheduledFind(repo).catch(() => {});
    if (repo.config.closeWindows) await closeIdleFixerWindows(repo);
  }
};

/** Pushes the issue's new local commits to its already-open PR. */
export const pushToPullRequest = async (repo: RepoContext, number: number): Promise<string> => {
  const issue = getIssue(repo, number);
  const ahead = issue.pr?.state === "OPEN" ? await unpushedCount(repo, issue.branch) : null;
  const refusal = pushBlocker(issue, ahead);
  if (refusal?.code === "nothing-to-push") return refusal.reason;
  enforce(refusal);
  if (!issue.pr) throw new Error(`#${number} has no open PR to push to`);
  await pushBranch(issue.worktree, issue.branch);
  logEvent(repo, {
    kind: "pr-pushed",
    issue: number,
    pr: issue.pr.number,
    text: `${ahead ?? "new"} commit${ahead === 1 ? "" : "s"}`,
  });
  return `Pushed ${ahead ?? "the"} new commit${ahead === 1 ? "" : "s"} to PR #${issue.pr.number} — its AI review is now out of date; enter on the PRs tab reviews it again`;
};
