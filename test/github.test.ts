import { describe, expect, test } from "bun:test";
import { closingIssuesOf, summarizeChecks } from "../src/github";

describe("summarizeChecks", () => {
  test("no checks", () => expect(summarizeChecks(null)).toBe("none"));
  test("any failure wins", () =>
    expect(summarizeChecks([{ conclusion: "SUCCESS" }, { conclusion: "FAILURE" }, { status: "IN_PROGRESS" }])).toBe(
      "fail",
    ));
  test("anything still running is pending", () =>
    expect(summarizeChecks([{ conclusion: "SUCCESS" }, { status: "IN_PROGRESS", conclusion: "" }])).toBe("pending"));
  test("success, skipped and neutral pass", () =>
    expect(
      summarizeChecks([
        { conclusion: "SUCCESS" },
        { conclusion: "SKIPPED" },
        { state: "SUCCESS" },
        { conclusion: "NEUTRAL" },
      ]),
    ).toBe("pass"));
});

describe("closingIssuesOf", () => {
  test("reads GitHub's closing keywords, once each", () => {
    expect(closingIssuesOf("Fixes #912\n\ncloses #906, resolved: #12 and fixes #912")).toEqual([912, 906, 12]);
  });
  test("skips plain mentions and other repos", () => {
    expect(closingIssuesOf("see #5, refs #6, fixes other/repo#7, prefix#8")).toEqual([]);
  });
});
