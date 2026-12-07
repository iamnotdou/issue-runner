// `m` on the PRs tab: approve the PR as you, then merge it (auto-merge when
// checks are still running). No `--admin` unless config `adminMerge` is on,
// and then only for your own PR with its checks finished (GitHub won't let you
// approve it); otherwise branch rules stay enforced and a refusal is shown.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRepoConfig } from "../config";
import { logEvent } from "../events";
import { exec } from "../exec";
import type { PullRequestSummary } from "../github";
import { pullRequestMergeability } from "../github";
import type { RepoContext } from "../repo";
import { mergeBlocker, Refused } from "../rules";
import { prReviewState } from "./pr-review";

export type MergeMethod = "merge" | "squash" | "rebase";

export type PrMergeStatus = {
  state: "merging" | "auto" | "merged" | "failed";
  message: string;
  at: string;
};

const DEFAULT_METHOD: MergeMethod = "merge";

const file = (repo: RepoContext, pr: number): string => join(repo.home, "pr-merges", `${pr}.json`);

export const mergeMethodOf = (repo: RepoContext): MergeMethod =>
  readRepoConfig(repo.home).prMergeMethod ?? DEFAULT_METHOD;

export const readMergeStatus = (repo: RepoContext, pr: number): PrMergeStatus | null => {
  const f = file(repo, pr);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as PrMergeStatus) : null;
};

const writeMergeStatus = (repo: RepoContext, pr: number, state: PrMergeStatus["state"], message: string): void => {
  mkdirSync(join(repo.home, "pr-merges"), { recursive: true });
  writeFileSync(file(repo, pr), `${JSON.stringify({ state, message, at: new Date().toISOString() }, null, 2)}\n`);
};

let viewer: string | null = null;

/** Your GitHub login (whose name approvals and merges go out under). */
export const viewerLogin = async (repo: RepoContext): Promise<string> => {
  if (viewer) return viewer;
  const r = await exec(["gh", "api", "user", "-q", ".login"], repo.root);
  viewer = r.code === 0 ? r.stdout : "";
  return viewer;
};

export type MergePlan = {
  approve: boolean;
  ownPr: boolean;
  auto: boolean;
  method: MergeMethod;
  /** Merge with `--admin`, past the branch rules (config `adminMerge`, your own PR, checks finished). */
  admin: boolean;
  /** Why it can't merge right now (conflicts with the base), checked live just before. */
  conflict: string | null;
};

/** Why the PR can't merge right now (conflicts with its base), asked of GitHub live; null when it can. */
const liveConflict = async (repo: RepoContext, pr: PullRequestSummary): Promise<string | null> => {
  const live = await pullRequestMergeability(repo, pr.number).catch(() => ({
    mergeable: pr.mergeable,
    mergeStateStatus: "",
  }));
  return live.mergeable === "CONFLICTING" || live.mergeStateStatus === "DIRTY"
    ? `it conflicts with ${pr.baseRefName} — send it back to be fixed`
    : null;
};

/**
 * Merge with `--admin` only when the maintainer turned on `adminMerge`, the PR
 * is their own (GitHub won't let them approve it) and its checks have finished
 * (gh refuses `--admin` with `--auto`, so a running PR keeps auto-merge).
 */
export const shouldUseAdmin = (p: { ownPr: boolean; auto: boolean; adminMerge: boolean }): boolean =>
  p.adminMerge && p.ownPr && !p.auto;

/** What `m` will do for this PR — shown in the confirm prompt before anything happens. */
export const planMerge = async (repo: RepoContext, pr: PullRequestSummary): Promise<MergePlan> => {
  const [me, conflict] = await Promise.all([viewerLogin(repo), liveConflict(repo, pr)]);
  const ownPr = me !== "" && me === pr.author.login;
  const auto = pr.checks === "pending";
  return {
    conflict,
    ownPr,
    approve: !ownPr && pr.reviewDecision !== "APPROVED",
    auto,
    method: mergeMethodOf(repo),
    admin: shouldUseAdmin({ ownPr, auto, adminMerge: readRepoConfig(repo.home).adminMerge === true }),
  };
};

const ghError = (r: { stdout: string; stderr: string }): string =>
  ((r.stderr || r.stdout).split("\n").find((l) => l.trim()) ?? "gh failed").replace(/^X\s+/, "");

/** Approves (unless it's your own PR or already approved), then merges or turns on auto-merge. */
export const mergePullRequest = async (repo: RepoContext, pr: PullRequestSummary, plan: MergePlan): Promise<string> => {
  const n = String(pr.number);
  // The gate holds for every caller, not only the dashboard's `m`.
  const refusal = mergeBlocker(pr, prReviewState(repo, pr.number));
  if (refusal) throw new Refused({ code: refusal.code, reason: `Not merging PR #${n}: ${refusal.reason}` });
  // Conflicts again, live: the base may have moved since the plan was shown.
  const conflict = plan.conflict ?? (await liveConflict(repo, pr));
  if (conflict) throw new Refused({ code: "conflict", reason: `Not merging PR #${n}: ${conflict}` });
  writeMergeStatus(repo, pr.number, "merging", plan.approve ? "approving" : "merging");
  if (plan.approve) {
    const r = await exec(["gh", "pr", "review", n, "--approve", "--repo", repo.slug], repo.root);
    if (r.code !== 0) {
      const message = `approve failed: ${ghError(r)}`;
      writeMergeStatus(repo, pr.number, "failed", message);
      logEvent(repo, { kind: "merge-failed", pr: pr.number, text: message });
      throw new Error(`PR #${n} ${message}`);
    }
  }
  if (plan.approve) logEvent(repo, { kind: "approved", pr: pr.number, text: "approved as you" });
  const args = ["gh", "pr", "merge", n, `--${plan.method}`, "--repo", repo.slug];
  if (plan.auto) args.push("--auto");
  else if (plan.admin) args.push("--admin");
  const r = await exec(args, repo.root);
  if (r.code !== 0) {
    const reason = ghError(r);
    const hint =
      plan.ownPr && /review|approv|polic|protected|ruleset/i.test(reason)
        ? " — GitHub needs an approval from someone else (you can't approve your own PR)"
        : "";
    const message = `${reason}${hint}`;
    writeMergeStatus(repo, pr.number, "failed", message);
    logEvent(repo, { kind: "merge-failed", pr: pr.number, text: message });
    throw new Error(`PR #${n} not merged: ${message}`);
  }
  if (plan.auto) {
    writeMergeStatus(repo, pr.number, "auto", "auto-merge on: GitHub merges it when checks pass");
    logEvent(repo, { kind: "auto-merge", pr: pr.number, text: `${plan.method} once checks pass` });
    return `PR #${n}: auto-merge on — GitHub merges it when its checks pass`;
  }
  writeMergeStatus(repo, pr.number, "merged", "merged");
  logEvent(repo, {
    kind: "merged",
    pr: pr.number,
    text: `into ${pr.baseRefName} (${plan.method}${plan.admin ? ", --admin" : ""})`,
  });
  return `PR #${n} merged into ${pr.baseRefName}${plan.approve ? " (approved first)" : ""}`;
};
