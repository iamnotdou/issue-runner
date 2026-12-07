import { existsSync } from "node:fs";
import { exec, execOrThrow } from "./exec";
import type { RepoContext } from "./repo";

export type EnsureWorktreeReturnType = { created: boolean };

/**
 * Makes sure `path` is a worktree on `branch`. A new branch starts from the
 * freshest `origin/<base>` (falling back to the local base); an existing
 * branch or worktree is reused so a restart keeps its work.
 */
export const ensureWorktree = async (
  repo: RepoContext,
  branch: string,
  path: string,
): Promise<EnsureWorktreeReturnType> => {
  if (existsSync(path)) {
    const top = await exec(["git", "rev-parse", "--show-toplevel"], path);
    if (top.code === 0) return { created: false };
    throw new Error(`${path} exists but is not a git worktree`);
  }
  const base = repo.defaultBranch;
  await exec(["git", "fetch", "--quiet", "origin", base], repo.root);
  const branchExists =
    (await exec(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repo.root)).code === 0;
  if (branchExists) {
    await execOrThrow(["git", "worktree", "add", "--quiet", path, branch], repo.root);
  } else {
    const remoteBase =
      (await exec(["git", "rev-parse", "--verify", "--quiet", `origin/${base}`], repo.root)).code === 0;
    await execOrThrow(
      ["git", "worktree", "add", "--quiet", "--no-track", "-b", branch, path, remoteBase ? `origin/${base}` : base],
      repo.root,
    );
  }
  return { created: true };
};
