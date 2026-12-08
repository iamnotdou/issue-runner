// Settling against a real throwaway git repo: what it removes, and what it must leave.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { settleIssue } from "../src/lifecycle";
import type { RepoContext } from "../src/repo";
import { getIssue, trackIssues, updateIssue } from "../src/state";

let dir: string;
let repo: RepoContext;

const git = (args: string[], cwd: string): void => {
  const r = Bun.spawnSync(
    [
      "git",
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { cwd, stdout: "ignore", stderr: "pipe" },
  );
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
};

/** Tracks issue `n` with its worktree on its own branch, as `issues start` leaves it. */
const start = (n: number): string => {
  trackIssues(repo, [{ number: n, title: `Issue ${n}` }]);
  const { worktree, branch } = getIssue(repo, n);
  git(["worktree", "add", "-q", "-b", branch, worktree, "main"], repo.root);
  return worktree;
};

const commit = (worktree: string, file: string): void => {
  writeFileSync(join(worktree, file), "x\n");
  git(["add", "."], worktree);
  git(["commit", "-qm", file], worktree);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ir-settle-"));
  const root = join(dir, "repo");
  mkdirSync(root);
  git(["init", "-q", "-b", "main"], root);
  writeFileSync(join(root, "a.txt"), "a\n");
  git(["add", "."], root);
  git(["commit", "-qm", "base"], root);
  const home = join(dir, "home");
  repo = {
    root,
    slug: "o/r",
    defaultBranch: "main",
    home,
    worktreesDir: join(home, "worktrees"),
    stateFile: join(home, "state.json"),
    tmuxSession: `ir-test-none-${process.pid}`,
    config: {},
  } as RepoContext;
  mkdirSync(repo.worktreesDir, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("settling an issue", () => {
  test("nothing in the worktree: it is removed with its branch", async () => {
    const worktree = start(1);
    expect(await settleIssue(repo, 1)).toEqual({ removedWorktree: true, kept: null });
    expect(existsSync(worktree)).toBe(false);
    expect(getIssue(repo, 1).settledAt).not.toBeNull();
  });

  test("no commits but an untracked file: the worktree stays, with the file", async () => {
    const worktree = start(2);
    writeFileSync(join(worktree, "fix.ts"), "the whole fix, never committed\n");
    expect(await settleIssue(repo, 2)).toEqual({ removedWorktree: false, kept: "uncommitted" });
    expect(existsSync(join(worktree, "fix.ts"))).toBe(true);
    expect(getIssue(repo, 2).settledAt).not.toBeNull();
  });

  test("no commits but a changed file: the worktree stays", async () => {
    const worktree = start(3);
    writeFileSync(join(worktree, "a.txt"), "edited\n");
    expect((await settleIssue(repo, 3)).kept).toBe("uncommitted");
    expect(existsSync(worktree)).toBe(true);
  });

  test("commits that are in no merged PR: the worktree stays", async () => {
    const worktree = start(4);
    commit(worktree, "fix.ts");
    expect(await settleIssue(repo, 4)).toEqual({ removedWorktree: false, kept: "unmerged" });
    expect(existsSync(worktree)).toBe(true);
  });

  test("a merged PR, clean worktree: removed; with more work left in it: kept", async () => {
    const merged = { number: 9, url: "u", state: "MERGED" as const, isDraft: false, checks: "pass" as const };
    const clean = start(5);
    commit(clean, "fix.ts");
    updateIssue(repo, 5, { pr: merged });
    expect(await settleIssue(repo, 5)).toEqual({ removedWorktree: true, kept: null });
    expect(existsSync(clean)).toBe(false);

    const dirty = start(6);
    commit(dirty, "fix.ts");
    writeFileSync(join(dirty, "later.ts"), "written after the merge\n");
    updateIssue(repo, 6, { pr: merged });
    expect((await settleIssue(repo, 6)).kept).toBe("uncommitted");
    expect(existsSync(join(dirty, "later.ts"))).toBe(true);
  });
});
