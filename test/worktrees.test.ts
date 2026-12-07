import { describe, expect, test } from "bun:test";
import { ownerOf, parseWorktreeList } from "../src/worktrees";

describe("parseWorktreeList", () => {
  test("branch, detached, locked and prunable worktrees", () => {
    const porcelain = [
      "worktree /repo\nHEAD 1111111aaaa\nbranch refs/heads/main",
      "worktree /home/wt/issue-12\nHEAD 2222222bbbb\nbranch refs/heads/fix/issue-12\nlocked",
      "worktree /home/wt/pr-40\nHEAD 3333333cccc\ndetached",
      "worktree /gone\nHEAD 4444444dddd\nbranch refs/heads/old\nprunable gitdir file points to non-existent location",
    ].join("\n\n");
    expect(parseWorktreeList(`${porcelain}\n`)).toEqual([
      { path: "/repo", sha: "1111111", branch: "main", locked: false, prunable: false },
      { path: "/home/wt/issue-12", sha: "2222222", branch: "fix/issue-12", locked: true, prunable: false },
      { path: "/home/wt/pr-40", sha: "3333333", branch: null, locked: false, prunable: false },
      { path: "/gone", sha: "4444444", branch: "old", locked: false, prunable: true },
    ]);
  });
});

describe("ownerOf", () => {
  const own = (path: string) => ownerOf(path, "/repo", "/home/wt");

  test("issue-runner's folders say what they are for", () => {
    expect(own("/repo")).toEqual({ kind: "main" });
    expect(own("/home/wt/issue-12")).toEqual({ kind: "issue", number: 12 });
    expect(own("/home/wt/pr-40")).toEqual({ kind: "pr-review", number: 40 });
    expect(own("/home/wt/review-k3j2")).toEqual({ kind: "blind-review" });
  });

  test("anything else is someone else's", () => {
    expect(own("/elsewhere/issue-12")).toEqual({ kind: "other" });
    expect(own("/home/wt/scratch")).toEqual({ kind: "other" });
  });
});
