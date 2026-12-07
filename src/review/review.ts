// Blind PR review: an optional step after a PR is open. A fresh session reads
// the PR's code with no idea why it was written, writes what it thinks the
// change does and whether it can merge, and only then gets the issue to
// compare against. Everything lives in this folder plus a few one-line hooks
// (see docs/dashboard.md → "Blind PR review"); `"review": false` in config.json turns it off.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeArgs, claudeCommand, maxSessionsOf, readRepoConfig } from "../config";
import { logEvent } from "../events";
import { exec, execOrThrow, shellQuote } from "../exec";
import type { RawCheck } from "../github";
import { fetchIssue } from "../github";
import type { RepoContext } from "../repo";
import { getIssue, readState } from "../state";
import { killWindow, openWindow, sendLine } from "../tmux";
import type { ReviewPaths } from "./prompts";
import { buildBlindPrompt, compareMessage, issueDocument } from "./prompts";

export type ReviewPhase = "blind" | "compare" | "done";

export type ReviewRecord = {
  /** Anonymous id: names the folder, worktree and window, so none of them carry the issue number. */
  id: string;
  issue: number;
  pr: number;
  headSha: string;
  sessionId: string;
  phase: ReviewPhase;
  /** The verdict line once phase 2 is done: `READY`, `CHANGES: …`, `WRONG TARGET: …`. */
  verdict: string | null;
  appliesCleanly: boolean;
  startedAt: string;
};

type Reviews = Record<string, ReviewRecord>;

export type ReviewFiles = ReviewPaths & {
  dir: string;
  prompt: string;
  script: string;
  ended: string;
  worktree: string;
};

const BLIND_SETTLE_MS = 4000;

export const reviewEnabled = (repo: RepoContext): boolean => readRepoConfig(repo.home).review !== false;

const reviewModel = (repo: RepoContext): string | undefined => {
  const review = readRepoConfig(repo.home).review;
  return review && typeof review === "object" ? review.model : undefined;
};

export const reviewWindowName = (id: string): string => `rv-${id}`;

export const reviewFiles = (repo: RepoContext, id: string): ReviewFiles => {
  const dir = join(repo.home, "reviews", id);
  return {
    dir,
    diff: join(dir, "pr.diff"),
    blind: join(dir, "blind-review.md"),
    issue: join(dir, "issue.md"),
    review: join(dir, "review.md"),
    verdict: join(dir, "verdict"),
    prompt: join(dir, "prompt.md"),
    script: join(dir, "run.zsh"),
    ended: join(dir, "ended"),
    worktree: join(repo.worktreesDir, `review-${id}`),
  };
};

const reviewsFile = (repo: RepoContext): string => join(repo.home, "reviews.json");

const readReviews = (repo: RepoContext): Reviews => {
  const file = reviewsFile(repo);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Reviews) : {};
};

const writeReviews = (repo: RepoContext, reviews: Reviews): void => {
  const file = reviewsFile(repo);
  writeFileSync(`${file}.tmp`, `${JSON.stringify(reviews, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
};

const saveReview = (repo: RepoContext, record: ReviewRecord): void => {
  writeReviews(repo, { ...readReviews(repo), [String(record.issue)]: record });
};

export const getReview = (repo: RepoContext, issue: number): ReviewRecord | null =>
  readReviews(repo)[String(issue)] ?? null;

const isActive = (repo: RepoContext, r: ReviewRecord): boolean =>
  r.phase !== "done" && !existsSync(reviewFiles(repo, r.id).ended);

/** Reviews holding a session slot right now. */
export const activeReviews = (repo: RepoContext): ReviewRecord[] =>
  Object.values(readReviews(repo)).filter((r) => isActive(repo, r));

/** The scheduler counts these with the fixers. */
export const activeReviewCount = (repo: RepoContext): number => activeReviews(repo).length;

/** Ends a review whose session is gone (a restart), so it stops holding a slot. Its files stay. */
export const markReviewInterrupted = (repo: RepoContext, record: ReviewRecord): void => {
  writeFileSync(reviewFiles(repo, record.id).ended, "");
  logEvent(repo, { kind: "problem", issue: record.issue, text: "blind review interrupted — its session was gone" });
};

/**
 * Stops a review and deletes its checkout. `keepFiles` keeps its reports and
 * record (settling); otherwise they go too (discard, or a new review).
 */
export const removeReview = async (
  repo: RepoContext,
  issue: number,
  options: { keepFiles?: boolean } = {},
): Promise<void> => {
  const reviews = readReviews(repo);
  const record = reviews[String(issue)];
  if (!record) return;
  const f = reviewFiles(repo, record.id);
  await killWindow(repo.tmuxSession, reviewWindowName(record.id));
  if (existsSync(f.worktree)) await exec(["git", "worktree", "remove", "--force", f.worktree], repo.root);
  await exec(["git", "worktree", "prune"], repo.root);
  if (options.keepFiles) {
    if (record.phase !== "done") writeFileSync(f.ended, "");
    return;
  }
  rmSync(f.dir, { recursive: true, force: true });
  delete reviews[String(issue)];
  writeReviews(repo, reviews);
};

type PrSnapshot = {
  headRefOid: string;
  baseRefName: string;
  mergeable: string;
  mergeStateStatus: string;
  statusCheckRollup: (RawCheck & { name?: string; context?: string })[] | null;
};

const checksText = (pr: PrSnapshot): string => {
  const checks = pr.statusCheckRollup ?? [];
  if (checks.length === 0) return "  (no checks reported)";
  return checks
    .map(
      (c) =>
        `  - ${c.name ?? c.context ?? "check"}: ${(c.conclusion || c.state || c.status || "pending").toLowerCase()}`,
    )
    .join("\n");
};

/** `git diff` written straight to a file: a trimmed patch would not apply. */
const writeDiff = async (repo: RepoContext, from: string, to: string, file: string): Promise<void> => {
  const proc = Bun.spawn(["git", "diff", "--binary", from, to], {
    cwd: repo.root,
    stdout: Bun.file(file),
    stderr: "pipe",
  });
  if ((await proc.exited) !== 0) throw new Error(`git diff failed: ${await new Response(proc.stderr).text()}`);
};

/** A detached checkout at `at` with the PR applied as uncommitted edits (new files shown by `git diff` too). */
const checkoutWithPatch = async (repo: RepoContext, worktree: string, at: string, diff: string): Promise<boolean> => {
  // No hooks: a repo's post-checkout may seed node_modules/.env, which a read-only review doesn't need.
  await execOrThrow(["git", "-c", "core.hooksPath=/dev/null", "worktree", "add", "--detach", worktree, at], repo.root);
  if ((await exec(["git", "apply", "--whitespace=nowarn", diff], worktree)).code !== 0) {
    await exec(["git", "worktree", "remove", "--force", worktree], repo.root);
    return false;
  }
  await exec(["git", "add", "--intent-to-add", "--all"], worktree);
  return true;
};

const launcher = (repo: RepoContext, record: ReviewRecord, firstMessage: { file?: string; line?: string }): string => {
  const f = reviewFiles(repo, record.id);
  const claude = claudeCommand(repo.config);
  const model = reviewModel(repo);
  const args = [
    ...claudeArgs(repo.config),
    ...(model ? ["--model", model] : []),
    // Blindness: no GitHub from inside the session. Listed before --session-id, which ends the list.
    "--disallowedTools",
    "Bash(gh:*)",
    "WebFetch",
  ]
    .map(shellQuote)
    .join(" ");
  const first = firstMessage.file
    ? ` "$(cat ${shellQuote(firstMessage.file)})"`
    : firstMessage.line
      ? ` ${shellQuote(firstMessage.line)}`
      : "";
  const session = firstMessage.line ? `--resume ${record.sessionId}` : `--session-id ${record.sessionId}`;
  return `#!/bin/zsh
# generated by issue-runner: blind PR review ${record.id}
cd ${shellQuote(f.worktree)} || exit 1
export PATH=${shellQuote(process.env.PATH ?? "")}
export ISSUE_RUNNER_SESSION=blind-review
echo "\\e[38;2;94;106;210m◆\\e[0m issue-runner · blind PR review · ${record.id}"
echo "\\e[38;2;138;143;152mdetach with ctrl-b d — the session keeps running\\e[0m"
${shellQuote(claude)} ${args} ${session}${first}
touch ${shellQuote(f.ended)}
echo
exec zsh -i
`;
};

/**
 * Starts a blind review of the issue's open PR: the PR as GitHub has it now,
 * applied to the current base in an anonymous checkout, CI and mergeability
 * read up front so the session needs no GitHub access.
 */
export const startReview = async (repo: RepoContext, issue: number): Promise<ReviewRecord> => {
  if (!reviewEnabled(repo)) throw new Error('blind review is off ("review": false in config.json)');
  const tracked = getIssue(repo, issue);
  if (tracked.pr?.state !== "OPEN") throw new Error(`#${issue} has no open PR to review`);
  const existing = getReview(repo, issue);
  if (existing && isActive(repo, existing)) throw new Error(`#${issue} is already being reviewed — b jumps in`);
  const fixing = Object.values(readState(repo).issues).filter((i) => i.status === "fixing" && !i.settledAt).length;
  const slots = maxSessionsOf(repo.home);
  if (fixing + activeReviewCount(repo) >= slots) {
    throw new Error(`all ${slots} session slots are busy — wait, or + adds one`);
  }
  await removeReview(repo, issue);

  const pr = JSON.parse(
    await execOrThrow(
      [
        "gh",
        "pr",
        "view",
        String(tracked.pr.number),
        "--repo",
        repo.slug,
        "--json",
        "headRefOid,baseRefName,mergeable,mergeStateStatus,statusCheckRollup",
      ],
      repo.root,
    ),
  ) as PrSnapshot;
  // The PR's own base, as GitHub would merge it.
  const base = `origin/${pr.baseRefName}`;
  await execOrThrow(
    ["git", "fetch", "--quiet", "origin", `${pr.baseRefName}:refs/remotes/${base}`, `pull/${tracked.pr.number}/head`],
    repo.root,
  );
  const mergeBase = await execOrThrow(["git", "merge-base", base, pr.headRefOid], repo.root);

  const id = randomUUID().slice(0, 8);
  const f = reviewFiles(repo, id);
  mkdirSync(f.dir, { recursive: true });
  await writeDiff(repo, mergeBase, pr.headRefOid, f.diff);
  const appliesCleanly = await checkoutWithPatch(repo, f.worktree, base, f.diff);
  if (!appliesCleanly && !(await checkoutWithPatch(repo, f.worktree, mergeBase, f.diff))) {
    throw new Error("could not lay the PR's diff onto a checkout");
  }

  const record: ReviewRecord = {
    id,
    issue,
    pr: tracked.pr.number,
    headSha: pr.headRefOid,
    sessionId: randomUUID(),
    phase: "blind",
    verdict: null,
    appliesCleanly,
    startedAt: new Date().toISOString(),
  };
  writeFileSync(
    f.prompt,
    buildBlindPrompt({
      paths: f,
      base: pr.baseRefName,
      checks: checksText(pr),
      mergeable: `${pr.mergeable.toLowerCase()} (${pr.mergeStateStatus.toLowerCase()})`,
      appliesCleanly,
    }),
  );
  writeFileSync(f.script, launcher(repo, record, { file: f.prompt }));
  await openWindow(repo.tmuxSession, reviewWindowName(id), f.worktree, f.script);
  saveReview(repo, record);
  return record;
};

const fileReady = (file: string): boolean =>
  existsSync(file) && statSync(file).size > 0 && Date.now() - statSync(file).mtimeMs > BLIND_SETTLE_MS;

/**
 * One automation tick: once the blind review is written, hand over the issue;
 * once the verdict is written, the review is done.
 */
export const syncReviews = async (repo: RepoContext, windows: Set<string>): Promise<void> => {
  for (const record of Object.values(readReviews(repo))) {
    const f = reviewFiles(repo, record.id);
    if (record.phase === "blind" && fileReady(f.blind)) {
      writeFileSync(f.issue, issueDocument(await fetchIssue(repo, record.issue)));
      const message = compareMessage(f);
      const name = reviewWindowName(record.id);
      if (windows.has(name) && !existsSync(f.ended)) {
        await sendLine(repo.tmuxSession, name, message);
      } else {
        rmSync(f.ended, { force: true });
        writeFileSync(f.script, launcher(repo, record, { line: message }));
        await killWindow(repo.tmuxSession, name);
        await openWindow(repo.tmuxSession, name, f.worktree, f.script);
      }
      saveReview(repo, { ...record, phase: "compare" });
      logEvent(repo, { kind: "blind-review", issue: record.issue, text: "blind pass done — comparing with the issue" });
    } else if (record.phase === "compare" && existsSync(f.verdict)) {
      const verdict = readFileSync(f.verdict, "utf8").trim().split("\n")[0] ?? "";
      if (verdict) {
        saveReview(repo, { ...record, phase: "done", verdict });
        logEvent(repo, { kind: "blind-review", issue: record.issue, text: verdict });
      }
    }
  }
};

export type ReviewView = {
  record: ReviewRecord;
  /** Its session has not ended (the window may still be starting). */
  live: boolean;
  window: string;
  blind: string | null;
  review: string | null;
};

const readIfExists = (file: string): string | null => (existsSync(file) ? readFileSync(file, "utf8") : null);

/** What the dashboard shows for one issue's review. */
export const reviewView = (repo: RepoContext, issue: number): ReviewView | null => {
  const record = getReview(repo, issue);
  if (!record) return null;
  const f = reviewFiles(repo, record.id);
  return {
    record,
    live: !existsSync(f.ended),
    window: reviewWindowName(record.id),
    blind: readIfExists(f.blind),
    review: readIfExists(f.review),
  };
};
