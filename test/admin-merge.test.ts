import { describe, expect, test } from "bun:test";
import { shouldUseAdmin } from "../src/pr-review/pr-merge";

describe("--admin merges", () => {
  test("only your own PR, with checks finished, when adminMerge is on", () => {
    expect(shouldUseAdmin({ adminMerge: true, ownPr: true, auto: false })).toBe(true);
  });

  test("off by default", () => {
    expect(shouldUseAdmin({ adminMerge: false, ownPr: true, auto: false })).toBe(false);
  });

  test("someone else's PR is approved as you, not forced", () => {
    expect(shouldUseAdmin({ adminMerge: true, ownPr: false, auto: false })).toBe(false);
  });

  test("checks still running keep auto-merge", () => {
    expect(shouldUseAdmin({ adminMerge: true, ownPr: true, auto: true })).toBe(false);
  });
});
