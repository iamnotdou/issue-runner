import { homedir } from "node:os";
import { join } from "node:path";
import type { RepoConfig } from "./config";
import { readRepoConfig } from "./config";

export type RepoContext = {
  /** Absolute path of the git checkout the command was run in. */
  root: string;
  /** GitHub `owner/name`, from `gh repo view` in that checkout. */
  slug: string;
  /** Base branch for new worktrees: config `baseBranch`, else GitHub's default. */
  defaultBranch: string;
  /** ~/.issue-runner/repos/<owner>/<name> — state + worktrees for this repo. */
  home: string;
  worktreesDir: string;
  stateFile: string;
  config: RepoConfig;
  /** tmux session that holds one window per issue. */
  tmuxSession: string;
  /** The repo is private on GitHub. Unknown counts as public. */
  isPrivate?: boolean;
};

export const RUNNER_HOME = process.env.ISSUE_RUNNER_HOME ?? join(homedir(), ".issue-runner");

/** A non-default runner home (tests, a second setup) gets its own tmux sessions. */
const HOME_SUFFIX = process.env.ISSUE_RUNNER_HOME
  ? `-${Bun.hash(process.env.ISSUE_RUNNER_HOME).toString(36).slice(0, 6)}`
  : "";

const run = (cmd: string[], cwd: string): string => {
  const proc = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) {
    throw new Error(`${cmd.join(" ")} failed: ${proc.stderr.toString().trim()}`);
  }
  return proc.stdout.toString().trim();
};

/**
 * Resolves the repo from `cwd`. Inside an issue worktree, git reports the
 * worktree as the toplevel, so we use the common git dir to find the main
 * checkout — `issues ls` works the same from either place.
 */
export const resolveRepo = (cwd: string): RepoContext => {
  let commonDir: string;
  try {
    commonDir = run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], cwd);
  } catch {
    throw new Error(`not inside a git repository: ${cwd}`);
  }
  const root = commonDir.replace(/\/\.git\/?$/, "");
  const { nameWithOwner, defaultBranchRef, isPrivate } = JSON.parse(
    run(["gh", "repo", "view", "--json", "nameWithOwner,defaultBranchRef,isPrivate"], root),
  ) as { nameWithOwner: string; defaultBranchRef: { name: string }; isPrivate?: boolean };
  const home = join(RUNNER_HOME, "repos", ...nameWithOwner.split("/"));
  const config = readRepoConfig(home);
  return {
    root,
    slug: nameWithOwner,
    defaultBranch: config.baseBranch ?? defaultBranchRef.name,
    home,
    worktreesDir: join(home, "worktrees"),
    stateFile: join(home, "state.json"),
    config,
    tmuxSession: `ir-${nameWithOwner.replace(/[^A-Za-z0-9_-]/g, "-")}${HOME_SUFFIX}`,
    isPrivate: isPrivate === true,
  };
};
