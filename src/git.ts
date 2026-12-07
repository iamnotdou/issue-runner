import { existsSync } from "node:fs";
import { exec, execOrThrow } from "./exec";
import type { RepoContext } from "./repo";

export type DiffStat = { commits: number; files: number; added: number; removed: number };

const baseRef = async (repo: RepoContext): Promise<string> => {
  const remote = await exec(["git", "rev-parse", "--verify", "--quiet", `origin/${repo.defaultBranch}`], repo.root);
  return remote.code === 0 ? `origin/${repo.defaultBranch}` : repo.defaultBranch;
};

export const branchExists = async (repo: RepoContext, branch: string): Promise<boolean> =>
  (await exec(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repo.root)).code === 0;

export const branchHead = async (repo: RepoContext, branch: string): Promise<string | null> => {
  const r = await exec(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repo.root);
  return r.code === 0 ? r.stdout : null;
};

/** Commits and line changes on `branch` since it left the base branch. */
export const diffStat = async (repo: RepoContext, branch: string): Promise<DiffStat | null> => {
  if (!(await branchExists(repo, branch))) return null;
  const base = await baseRef(repo);
  const count = await exec(["git", "rev-list", "--count", `${base}..${branch}`], repo.root);
  const short = await exec(["git", "diff", "--shortstat", `${base}...${branch}`], repo.root);
  const num = (re: RegExp): number => Number(re.exec(short.stdout)?.[1] ?? 0);
  return {
    commits: Number(count.stdout) || 0,
    files: num(/(\d+) files? changed/),
    added: num(/(\d+) insertions?/),
    removed: num(/(\d+) deletions?/),
  };
};

export const commitSubjects = async (repo: RepoContext, branch: string): Promise<string[]> => {
  const base = await baseRef(repo);
  const r = await exec(["git", "log", "--format=%s", `${base}..${branch}`], repo.root);
  return r.code === 0 ? r.stdout.split("\n").filter(Boolean) : [];
};

export const pushBranch = (worktree: string, branch: string): Promise<string> =>
  execOrThrow(["git", "push", "-u", "origin", branch], worktree);

/** Removes the worktree and the local branch. The remote branch and any PR are left alone. */
export const removeWorktreeAndBranch = async (repo: RepoContext, worktree: string, branch: string): Promise<void> => {
  if (existsSync(worktree)) {
    await execOrThrow(["git", "worktree", "remove", "--force", worktree], repo.root);
  }
  await exec(["git", "worktree", "prune"], repo.root);
  if (await branchExists(repo, branch)) {
    await execOrThrow(["git", "branch", "-D", branch], repo.root);
  }
};

/** Local commits on `branch` that its remote branch doesn't have yet (null when it was never pushed). */
export const unpushedCount = async (repo: RepoContext, branch: string): Promise<number | null> => {
  const r = await exec(["git", "rev-list", "--count", `origin/${branch}..${branch}`], repo.root);
  return r.code === 0 ? Number(r.stdout) || 0 : null;
};
