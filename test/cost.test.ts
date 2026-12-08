import { describe, expect, test } from "bun:test";
import { budgetOf, issueSessions } from "../src/cost";
import type { RepoContext } from "../src/repo";
import type { TrackedIssue } from "../src/state";

const issue = (patch: Partial<TrackedIssue>): TrackedIssue =>
  ({
    round: 2,
    updatedAt: "t",
    sessions: [],
    fixerSessionId: null,
    verifierSessionId: null,
    budget: null,
    ...patch,
  }) as TrackedIssue;

describe("issue sessions", () => {
  test("recorded sessions, oldest first", () => {
    const sessions = [
      { id: "f", role: "fixer" as const, round: 1, startedAt: "a" },
      { id: "v", role: "verifier" as const, round: 1, startedAt: "b" },
    ];
    expect(issueSessions(issue({ sessions, fixerSessionId: "f", verifierSessionId: "v" }))).toEqual(sessions);
  });

  test("a fixer started before sessions were recorded still counts", () => {
    const got = issueSessions(
      issue({ fixerSessionId: "old-fixer", sessions: [{ id: "v", role: "verifier", round: 2, startedAt: "b" }] }),
    );
    expect(got.map((s) => s.id)).toEqual(["old-fixer", "v"]);
  });
});

describe("budget", () => {
  const repo = (maxCost?: number) => ({ config: { maxCost } }) as RepoContext;
  test("config maxCost, or more once a release raised it", () => {
    expect(budgetOf(repo(5), issue({}))).toBe(5);
    expect(budgetOf(repo(5), issue({ budget: 12 }))).toBe(12);
  });

  test("a raised budget never holds an issue below a maxCost that was raised or removed since", () => {
    expect(budgetOf(repo(100), issue({ budget: 30 }))).toBe(100);
    expect(budgetOf(repo(), issue({ budget: 30 }))).toBeNull();
    expect(budgetOf(repo(), issue({}))).toBeNull();
  });
});
