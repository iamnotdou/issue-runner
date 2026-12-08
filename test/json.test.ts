import { describe, expect, test } from "bun:test";
import type { PullRequestSummary } from "../src/github";
import { actionReport, actionResult, eventJson, issueJson, issueListJson, JSON_VERSION, prJson } from "../src/json";
import type { RepoContext } from "../src/repo";
import type { PrInfo, TrackedIssue } from "../src/state";

const tracked = (patch: Partial<TrackedIssue> = {}): TrackedIssue => ({
  number: 7,
  title: "Fix it",
  url: "https://github.com/o/r/issues/7",
  status: "verified",
  branch: "fix/issue-7",
  worktree: "/wt/issue-7",
  skill: "fix",
  pendingSkill: null,
  fixerSessionId: "secret-session",
  verifierSessionId: null,
  verdict: "pass",
  pr: null,
  round: 1,
  note: null,
  parked: null,
  sessions: [],
  budget: null,
  prRounds: 0,
  sentBackFor: null,
  settledAt: null,
  keepAfterMerge: false,
  updatedAt: "2026-11-11T00:00:00Z",
  ...patch,
});

const pr = (patch: Partial<PrInfo>): PrInfo => ({
  number: 70,
  url: "u",
  state: "OPEN",
  isDraft: false,
  checks: "pass",
  ...patch,
});

describe("issues ls --json contract (v1)", () => {
  test("has exactly these fields — changing them means bumping JSON_VERSION", () => {
    expect(Object.keys(issueJson(tracked())).sort()).toEqual(
      [
        "branch",
        "cost",
        "note",
        "number",
        "parked",
        "planReady",
        "pr",
        "round",
        "settled",
        "skill",
        "status",
        "title",
        "updatedAt",
        "url",
        "verdict",
        "waiting",
        "worktree",
      ].sort(),
    );
    expect(JSON_VERSION).toBe(1);
  });

  test("leaves internal fields out", () => {
    expect(JSON.stringify(issueJson(tracked()))).not.toContain("secret-session");
  });

  test("a queued issue with a pending skill is waiting, with that skill", () => {
    const j = issueJson(tracked({ status: "queued", skill: null, pendingSkill: "investigate" }));
    expect(j.waiting).toBe(true);
    expect(j.skill).toBe("investigate");
  });

  test.each([
    [{ state: "OPEN", isDraft: false }, "open"],
    [{ state: "OPEN", isDraft: true }, "draft"],
    [{ state: "MERGED" }, "merged"],
    [{ state: "CLOSED" }, "closed"],
  ] as const)("PR %o reads as %s", (patch, state) => {
    expect(issueJson(tracked({ pr: pr(patch) })).pr?.state).toBe(state);
  });

  test("the list carries the version and the repo", () => {
    const repo = { slug: "o/r", root: "/r", defaultBranch: "main" } as RepoContext;
    const list = issueListJson(repo, [tracked({ settledAt: "2026-11-11T01:00:00Z" })]);
    expect(list.v).toBe(1);
    expect(list.repo).toEqual({ slug: "o/r", root: "/r", base: "main" });
    expect(list.issues[0]?.settled).toBe(true);
  });
});

describe("action report contract (v1)", () => {
  test("a result has exactly these fields, unknown ones null", () => {
    const r = actionResult({ pr: 70, outcome: "merged", message: "PR #70 merged into main" });
    expect(r).toEqual({ issue: null, pr: 70, outcome: "merged", message: "PR #70 merged into main", url: null });
  });

  test("ok without an error; a refusal carries its code", () => {
    expect(actionReport("merge", [])).toEqual({ v: 1, command: "merge", ok: true, results: [], error: null });
    const refused = actionReport("merge", [], { code: "no-review", reason: "it has no finished AI review" });
    expect(refused.ok).toBe(false);
    expect(Object.keys(refused).sort()).toEqual(["command", "error", "ok", "results", "v"]);
  });
});

describe("issues prs --json contract (v1)", () => {
  const summary = {
    number: 70,
    title: "Fix it",
    url: "u",
    author: { login: "me" },
    headRefName: "fix/issue-7",
    headRefOid: "def",
    baseRefName: "main",
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    checks: "pass",
  } as PullRequestSummary;

  test("has exactly these fields; a review of an older head is outdated", () => {
    const j = prJson({
      pr: summary,
      issue: 7,
      review: {
        phase: "done",
        kind: "merge",
        verdict: "MERGE",
        headSha: "abc",
        startedAt: "",
        report: "secret report",
        window: "pr-70",
      },
      mergeBlocked: { code: "review-outdated", reason: "new commits came after the AI review" },
      sendBack: [],
    });
    expect(Object.keys(j).sort()).toEqual(
      [
        "author",
        "base",
        "checks",
        "head",
        "issue",
        "mergeBlocked",
        "mergeable",
        "number",
        "review",
        "sendBack",
        "state",
        "title",
        "url",
      ].sort(),
    );
    expect(j.review).toEqual({ phase: "done", kind: "merge", verdict: "MERGE", outdated: true });
    expect(JSON.stringify(j)).not.toContain("secret report");
  });
});

describe("issues events --json contract (v1)", () => {
  test("one flat event per line, with its repo and whether it is a problem", () => {
    const repo = { slug: "o/r" } as RepoContext;
    expect(
      eventJson(repo, { id: "e1", at: "2026-11-11T00:00:00Z", kind: "merge-failed", pr: 70, text: "conflicts" }),
    ).toEqual({
      v: 1,
      id: "e1",
      repo: "o/r",
      at: "2026-11-11T00:00:00Z",
      kind: "merge-failed",
      issue: null,
      pr: 70,
      text: "conflicts",
      problem: true,
      approx: false,
    });
  });
});
