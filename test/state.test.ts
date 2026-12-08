import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RepoContext } from "../src/repo";
import { getIssue, trackIssues, updateIssue } from "../src/state";

const sandbox = (): RepoContext => {
  const home = mkdtempSync(join(tmpdir(), "ir-state-"));
  const repo = { slug: "o/r", root: home, home, stateFile: join(home, "state.json"), worktreesDir: join(home, "wt") };
  trackIssues(repo as RepoContext, [{ number: 1, title: "t" }]);
  return repo as RepoContext;
};

describe("parked", () => {
  const at = "2026-12-08T00:00:00Z";

  test("new issues are not parked, and older state files read as not parked", () => {
    const repo = sandbox();
    expect(getIssue(repo, 1).parked).toBeNull();
    expect(getIssue(repo, 1).sessions).toEqual([]);
  });

  test("is set with the status it stopped on, and survives changes that are not a status", () => {
    const repo = sandbox();
    updateIssue(repo, 1, { status: "failed", parked: { code: "rounds", at } });
    updateIssue(repo, 1, { note: "still there", budget: 3 });
    expect(getIssue(repo, 1).parked?.code).toBe("rounds");
  });

  test("any change of status clears it, so acting on a parked issue by hand releases it", () => {
    const repo = sandbox();
    updateIssue(repo, 1, { status: "blocked", parked: { code: "no-verdict", at } });
    updateIssue(repo, 1, { status: "verifying" });
    expect(getIssue(repo, 1).parked).toBeNull();
  });

  test("parking again replaces the reason", () => {
    const repo = sandbox();
    updateIssue(repo, 1, { status: "blocked", parked: { code: "no-verdict", at } });
    updateIssue(repo, 1, { status: "blocked", parked: { code: "cost", at, was: "verifying" } });
    expect(getIssue(repo, 1).parked).toEqual({ code: "cost", at, was: "verifying" });
  });
});
