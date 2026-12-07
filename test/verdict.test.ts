import { describe, expect, test } from "bun:test";
import { isNoVerdict, noVerdictNote, parseVerdict } from "../src/verdict";

describe("verdict line", () => {
  test("PASS and FAIL, any case, with or without a reason", () => {
    expect(parseVerdict("PASS\n")).toEqual({ kind: "pass" });
    expect(parseVerdict("pass — all checks green")).toEqual({ kind: "pass" });
    expect(parseVerdict("FAIL: the test still fails")).toEqual({ kind: "fail", reason: "the test still fails" });
    expect(parseVerdict("FAIL")).toEqual({ kind: "fail", reason: "verifier found problems" });
    expect(parseVerdict("PASSED")).toEqual({ kind: "pass" });
    expect(parseVerdict("FAILED: breaks on empty input")).toEqual({ kind: "fail", reason: "breaks on empty input" });
  });

  test("anything else is no verdict", () => {
    expect(parseVerdict("")).toBeNull();
    expect(parseVerdict("it should PASS")).toBeNull();
    expect(parseVerdict("looks good")).toBeNull();
  });

  test("the note says what happened and marks the issue as waiting for a verification", () => {
    expect(isNoVerdict({ status: "blocked", note: noVerdictNote("") })).toBe(true);
    expect(noVerdictNote("looks good\nmore")).toContain('"looks good"');
    expect(isNoVerdict({ status: "blocked", note: "setup failed: bun install" })).toBe(false);
    expect(isNoVerdict({ status: "verifying", note: noVerdictNote("") })).toBe(false);
    // A fixer's own reason is not mistaken for it.
    expect(isNoVerdict({ status: "blocked", note: "no verdict on which API to use" })).toBe(false);
  });
});
