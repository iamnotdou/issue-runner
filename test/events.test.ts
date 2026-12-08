import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ActivityEvent } from "../src/events";
import { eventsAfter, issueChanges, logEvent, newEventId, parseSince, readEvents } from "../src/events";
import type { RepoContext } from "../src/repo";
import type { TrackedIssue } from "../src/state";
import { activityItems } from "../src/tui/activity-view";

const base: TrackedIssue = {
  number: 912,
  title: "Vault unlock",
  url: "",
  status: "queued",
  branch: "fix/issue-912",
  worktree: "",
  skill: "fix",
  pendingSkill: null,
  fixerSessionId: null,
  verifierSessionId: null,
  verdict: null,
  pr: null,
  round: 0,
  note: null,
  parked: null,
  sessions: [],
  budget: null,
  prRounds: 0,
  sentBackFor: null,
  settledAt: null,
  keepAfterMerge: false,
  updatedAt: "",
};
const kinds = (a: TrackedIssue | undefined, b: TrackedIssue | undefined): string[] =>
  issueChanges(a, b).map((e) => e.kind);

describe("issueChanges", () => {
  test("tracked and discarded", () => {
    expect(kinds(undefined, base)).toEqual(["tracked"]);
    expect(kinds(base, undefined)).toEqual(["discarded"]);
  });
  test("the fix → verify loop", () => {
    const fixing = { ...base, status: "fixing" as const, round: 1, fixerSessionId: "a" };
    expect(kinds(base, fixing)).toEqual(["fixer-started"]);
    const verifying = { ...fixing, status: "verifying" as const };
    expect(kinds(fixing, verifying)).toEqual(["verify-started"]);
    const back = {
      ...verifying,
      status: "fixing" as const,
      round: 2,
      verdict: "fail" as const,
      note: "round 2: tests fail",
    };
    expect(issueChanges(verifying, back)).toEqual([
      { kind: "verify-failed", issue: 912, text: "round 1 → back to the fixer · tests fail" },
    ]);
    expect(kinds({ ...back, status: "verifying" }, { ...back, status: "verified", verdict: "pass" })).toEqual([
      "verified",
    ]);
  });
  test("sent back from a PR", () => {
    const verified = { ...base, status: "verified" as const, round: 1, fixerSessionId: "a" };
    expect(kinds(verified, { ...verified, status: "fixing", note: "PR #931 sent back: conflicts" })).toEqual([
      "sent-back",
    ]);
  });
  test("PR opened, checks, merged, settled", () => {
    const pr = { number: 931, url: "", state: "OPEN" as const, isDraft: false, checks: "pending" as const };
    const withPr = { ...base, pr };
    expect(kinds(base, withPr)).toEqual(["pr-opened"]);
    expect(kinds(withPr, { ...withPr, pr: { ...pr, checks: "fail" } })).toEqual(["checks-failed"]);
    expect(kinds(withPr, { ...withPr, pr: { ...pr, checks: "pass" } })).toEqual(["checks-passed"]);
    expect(kinds(withPr, { ...withPr, pr: { ...pr, state: "MERGED" } })).toEqual(["merged"]);
    expect(kinds(base, { ...base, settledAt: "x" })).toEqual(["settled"]);
  });
  test("nothing changed, nothing logged", () => {
    expect(kinds(base, { ...base, updatedAt: "later" })).toEqual([]);
  });
});

describe("activityItems", () => {
  const at = (h: number, m: number): string => new Date(2026, 10, 11, h, m).toISOString();
  const events = [
    { id: "e5", at: at(14, 10), kind: "verified" as const, issue: 912, text: "" },
    { id: "e4", at: at(14, 5), kind: "verify-started" as const, issue: 912, text: "" },
    { id: "e3", at: at(14, 0), kind: "fixer-done" as const, issue: 912, text: "" },
    { id: "e2", at: at(13, 0), kind: "merged" as const, pr: 931, text: "" },
    { id: "e1", at: at(11, 0), kind: "fixer-started" as const, issue: 912, text: "" },
  ];
  test("one day header; one issue's close events fold into one row", () => {
    const items = activityItems(events, new Set(), new Date(2026, 10, 11, 15).getTime());
    expect(items.map((i) => i.type)).toEqual(["day", "row", "row", "row"]);
    expect(items[1]?.type === "row" && items[1].events.length).toBe(3);
    expect(items[0]?.type === "day" && items[0].label.startsWith("Today")).toBe(true);
  });
  test("an unfolded row lists its events under it", () => {
    const key = activityItems(events, new Set(), Date.now())[1]?.key ?? "";
    expect(activityItems(events, new Set([key]), Date.now())).toHaveLength(7);
  });
});

describe("parseSince", () => {
  const now = Date.parse("2026-11-11T12:00:00Z");
  test("reads spans back from now and ISO dates", () => {
    expect(parseSince("15m", now)).toBe("2026-11-11T11:45:00.000Z");
    expect(parseSince("2h", now)).toBe("2026-11-11T10:00:00.000Z");
    expect(parseSince("1d", now)).toBe("2026-11-10T12:00:00.000Z");
    expect(parseSince("2026-11-01T00:00:00Z", now)).toBe("2026-11-01T00:00:00.000Z");
  });

  test("null for anything else", () => {
    expect(parseSince("soon", now)).toBeNull();
  });
});

describe("event ids", () => {
  const tempRepo = (): RepoContext => {
    const home = mkdtempSync(join(tmpdir(), "ir-events-"));
    return { home, stateFile: join(home, "state.json"), slug: "o/r" } as RepoContext;
  };

  test("new ids are unique and sort by time", () => {
    const a = newEventId("2026-11-11T10:00:00.000Z");
    const b = newEventId("2026-11-11T10:00:00.000Z");
    const later = newEventId("2026-11-11T10:00:00.001Z");
    expect(a).not.toBe(b);
    expect([later, b].sort()[1]).toBe(later);
  });

  test("logged events come back with their id; old lines get a stable one", () => {
    const repo = tempRepo();
    const file = join(repo.home, "events.jsonl");
    writeFileSync(file, `${JSON.stringify({ at: "2026-11-10T09:00:00Z", kind: "tracked", issue: 1, text: "old" })}\n`);
    logEvent(repo, { kind: "pr-pushed", issue: 7, pr: 70, text: "1 commit" });
    logEvent(repo, { kind: "pr-pushed", issue: 7, pr: 70, text: "1 commit" });
    const first = readEvents(repo).reverse();
    expect(first).toHaveLength(3);
    expect(first[0]?.id).toStartWith("legacy-");
    expect(new Set(first.map((e) => e.id)).size).toBe(3);
    expect(
      readEvents(repo)
        .reverse()
        .map((e) => e.id),
    ).toEqual(first.map((e) => e.id));
  });

  test("eventsAfter resumes after a known id and refuses an unknown one", () => {
    const e = (id: string): ActivityEvent => ({ id, at: "2026-11-11T00:00:00Z", kind: "tracked", text: "" });
    const log = [e("a"), e("b"), e("c")];
    expect(eventsAfter(log, "a").map((x) => x.id)).toEqual(["b", "c"]);
    expect(eventsAfter(log, "c")).toEqual([]);
    expect(() => eventsAfter(log, "gone")).toThrow("no event with id gone");
  });
});
