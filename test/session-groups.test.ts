import { describe, expect, test } from "bun:test";
import type { PrInfo, TrackedIssue } from "../src/state";
import { groupedRows, groupOf, sortByGroup, visibleRows } from "../src/tui/session-groups";

const issue = (number: number, patch: Partial<TrackedIssue> = {}): TrackedIssue => ({
  number,
  title: `issue ${number}`,
  url: "",
  status: "fixed",
  branch: "",
  worktree: "",
  skill: "fix",
  pendingSkill: null,
  fixerSessionId: null,
  verifierSessionId: null,
  verdict: null,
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
  updatedAt: "",
  ...patch,
});
const pr = (state: PrInfo["state"]): PrInfo => ({ number: 1, url: "", state, isDraft: false, checks: "none" });

describe("groupOf", () => {
  test("by what the issue waits on", () => {
    expect(groupOf(issue(1, { status: "fixing" }))).toBe("running");
    expect(groupOf(issue(1, { status: "verifying" }))).toBe("running");
    expect(groupOf(issue(1, { status: "queued" }))).toBe("waiting");
    for (const status of ["fixed", "verified", "failed", "blocked"] as const) {
      expect(groupOf(issue(1, { status }))).toBe("needs-you");
    }
  });

  test("a merged or closed PR wins over the status; settled wins over everything", () => {
    expect(groupOf(issue(1, { status: "failed", pr: pr("MERGED") }))).toBe("merged");
    expect(groupOf(issue(1, { status: "verifying", pr: pr("MERGED") }))).toBe("merged");
    expect(groupOf(issue(1, { pr: pr("CLOSED") }))).toBe("closed");
    expect(groupOf(issue(1, { status: "fixing", settledAt: "x" }))).toBe("settled");
  });
});

describe("sortByGroup and groupedRows", () => {
  const list = [
    issue(9, { pr: pr("MERGED") }),
    issue(8, { status: "fixing" }),
    issue(7, { status: "blocked" }),
    issue(6, { status: "verifying" }),
  ];

  test("sections in order, keeping the incoming order inside each", () => {
    expect(sortByGroup(list).map((t) => t.number)).toEqual([8, 6, 7, 9]);
  });

  test("a title with its count before each section", () => {
    const rows = groupedRows(sortByGroup(list)).map((r) =>
      r.type === "group" ? `${r.group}:${r.count}` : `#${r.issue.number}@${r.index}`,
    );
    expect(rows).toEqual(["running:2", "#8@0", "#6@1", "needs-you:1", "#7@2", "merged:1", "#9@3"]);
  });
});

describe("visibleRows", () => {
  // 3 sections of 3: rows are [g, 0, 1, 2, g, 3, 4, 5, g, 6, 7, 8]
  const list = [1, 2, 3].flatMap((g) =>
    [1, 2, 3].map((i) => issue(g * 10 + i, { status: g === 1 ? "fixing" : g === 2 ? "queued" : "failed" })),
  );
  const rows = groupedRows(sortByGroup(list));
  const shown = (offset: number, cursor: number, height: number): string[] =>
    visibleRows(rows, offset, cursor, height).map((r) => (r.type === "group" ? "g" : String(r.index)));

  test("from the top, the first title shows", () => {
    expect(shown(0, 0, 4)).toEqual(["g", "0", "1", "2"]);
  });

  test("the cursor stays visible though titles take rows", () => {
    expect(shown(0, 3, 4)).toEqual(["1", "2", "g", "3"]);
  });

  test("an offset at a section's first issue brings its title along", () => {
    expect(shown(3, 3, 3)).toEqual(["g", "3", "4"]);
  });
});
