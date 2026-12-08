// The Worktrees tab's data: every git worktree of the repo — the main checkout,
// issue-runner's (fixers, AI reviews, blind reviews) and any made by hand —
// with what it is for, its branch, uncommitted changes and distance from the
// base. Read-only: nothing in this file changes a worktree.
import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { exec } from "./exec";
import type { RepoContext } from "./repo";

export type WorktreeOwner =
  | { kind: "main" }
  | { kind: "issue"; number: number }
  | { kind: "pr-review"; number: number }
  | { kind: "blind-review" }
  | { kind: "finder" }
  | { kind: "baseline" }
  | { kind: "other" };

export type WorktreeSummary = {
  path: string;
  /** Short name: the folder name, or "main checkout". */
  name: string;
  owner: WorktreeOwner;
  /** Checked-out branch, or null when detached. */
  branch: string | null;
  sha: string;
  locked: boolean;
  /** Its folder is gone; `git worktree prune` would drop it. */
  missing: boolean;
  /** `git status --porcelain` lines: uncommitted changes and untracked files. */
  changes: string[];
  /** vs the base (origin/<base>): commits only here / only on the base. Null when git can't say. */
  ahead: number | null;
  behind: number | null;
  subject: string;
  /** Last commit, ISO date. */
  date: string;
};

type RawWorktree = { path: string; sha: string; branch: string | null; locked: boolean; prunable: boolean };

/** `git worktree list --porcelain` → one record per worktree. */
export const parseWorktreeList = (porcelain: string): RawWorktree[] => {
  const out: RawWorktree[] = [];
  for (const block of porcelain.split(/\n\n+/)) {
    const lines = block.split("\n").filter(Boolean);
    const path = lines.find((l) => l.startsWith("worktree "))?.slice("worktree ".length);
    if (!path) continue;
    const branch = lines.find((l) => l.startsWith("branch "))?.slice("branch refs/heads/".length) ?? null;
    out.push({
      path,
      sha: (lines.find((l) => l.startsWith("HEAD "))?.slice("HEAD ".length) ?? "").slice(0, 7),
      branch,
      locked: lines.some((l) => l === "locked" || l.startsWith("locked ")),
      prunable: lines.some((l) => l === "prunable" || l.startsWith("prunable ")),
    });
  }
  return out;
};

/** What a worktree is for, from where it is: issue-runner names its own `issue-<n>`, `pr-<n>`, `review-<id>`. */
export const ownerOf = (path: string, root: string, worktreesDir: string): WorktreeOwner => {
  if (path === root) return { kind: "main" };
  if (dirname(path) !== worktreesDir) return { kind: "other" };
  const name = basename(path);
  const issue = /^issue-(\d+)$/.exec(name);
  if (issue) return { kind: "issue", number: Number(issue[1]) };
  const pr = /^pr-(\d+)$/.exec(name);
  if (pr) return { kind: "pr-review", number: Number(pr[1]) };
  if (name.startsWith("review-")) return { kind: "blind-review" };
  if (name === "finder") return { kind: "finder" };
  if (name === "baseline") return { kind: "baseline" };
  return { kind: "other" };
};

const CHANGES_KEPT = 200;
const SEP = "\x1f";

const describe = async (repo: RepoContext, w: RawWorktree, base: string): Promise<WorktreeSummary> => {
  const owner = ownerOf(w.path, repo.root, repo.worktreesDir);
  const name = owner.kind === "main" ? "main checkout" : basename(w.path);
  const missing = w.prunable || !existsSync(w.path);
  const empty = { changes: [], ahead: null, behind: null, subject: "", date: "" };
  if (missing) return { path: w.path, name, owner, branch: w.branch, sha: w.sha, locked: w.locked, missing, ...empty };
  const [status, counts, last] = await Promise.all([
    exec(["git", "status", "--porcelain"], w.path),
    exec(["git", "rev-list", "--left-right", "--count", `HEAD...${base}`], w.path),
    exec(["git", "log", "-1", `--format=%s${SEP}%cI`], w.path),
  ]);
  const [ahead, behind] = counts.code === 0 ? counts.stdout.split(/\s+/).map(Number) : [];
  const [subject = "", date = ""] = last.stdout.split(SEP);
  return {
    path: w.path,
    name,
    owner,
    branch: w.branch,
    sha: w.sha,
    locked: w.locked,
    missing,
    changes: status.stdout.split("\n").filter(Boolean).slice(0, CHANGES_KEPT),
    ahead: ahead ?? null,
    behind: behind ?? null,
    subject,
    date,
  };
};

/** Every worktree: the main checkout first, then the newest commit first. */
export const listWorktrees = async (repo: RepoContext): Promise<WorktreeSummary[]> => {
  const r = await exec(["git", "worktree", "list", "--porcelain"], repo.root);
  if (r.code !== 0) throw new Error(`git worktree list failed: ${r.stderr}`);
  const remote = await exec(["git", "rev-parse", "--verify", "--quiet", `origin/${repo.defaultBranch}`], repo.root);
  const base = remote.code === 0 ? `origin/${repo.defaultBranch}` : repo.defaultBranch;
  const all = await Promise.all(parseWorktreeList(r.stdout).map((w) => describe(repo, w, base)));
  const main = all.filter((w) => w.owner.kind === "main");
  const rest = all.filter((w) => w.owner.kind !== "main").sort((a, b) => b.date.localeCompare(a.date));
  return [...main, ...rest];
};
