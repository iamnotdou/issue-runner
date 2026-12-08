import { describe, expect, test } from "bun:test";
import { notifyCommands } from "../src/notify";

const verified = { kind: "verified" as const, issue: 7, text: "first round" };

describe("notify", () => {
  test("off unless configured, and only on macOS", () => {
    expect(notifyCommands(undefined, "o/r", verified, "darwin")).toEqual([]);
    expect(notifyCommands("both", "o/r", verified, "linux")).toEqual([]);
  });

  test("sound, banner, or both", () => {
    expect(notifyCommands("sound", "o/r", verified, "darwin").map((c) => c[0])).toEqual(["afplay"]);
    expect(notifyCommands("banner", "o/r", verified, "darwin").map((c) => c[0])).toEqual(["osascript"]);
    expect(notifyCommands("both", "o/r", verified, "darwin").map((c) => c[0])).toEqual(["afplay", "osascript"]);
  });

  test("a different sound for what went wrong", () => {
    const good = notifyCommands("sound", "o/r", verified, "darwin")[0]?.[1];
    const bad = notifyCommands("sound", "o/r", { kind: "failed", issue: 7, text: "x" }, "darwin")[0]?.[1];
    expect(good).not.toBe(bad);
  });

  test("a review that does not clear the merge gets the bad sound", () => {
    const sound = (text: string) =>
      notifyCommands("sound", "o/r", { kind: "review-verdict", pr: 9, text }, "darwin")[0]?.[1];
    expect(sound("MERGE")).toContain("Glass");
    expect(sound("BLOCKED: secrets in the diff")).toContain("Basso");
    expect(sound("CHANGES: two bugs")).toContain("Basso");
  });

  test("routine events stay quiet", () => {
    expect(notifyCommands("both", "o/r", { kind: "fixer-started", issue: 7, text: "started" }, "darwin")).toEqual([]);
    expect(notifyCommands("both", "o/r", { kind: "verify-started", issue: 7, text: "round 1" }, "darwin")).toEqual([]);
  });

  test("text from an issue cannot break out of the AppleScript string", () => {
    const script = notifyCommands(
      "banner",
      "o/r",
      { kind: "blocked", issue: 7, text: 'say "hi"\\ \n& do it' },
      "darwin",
    )[0]?.[2];
    expect(script).toContain('\\"hi\\"');
    expect(script).toContain("\\\\");
    expect(script).not.toContain("\n");
  });
});
