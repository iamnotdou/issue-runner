import { afterEach, describe, expect, test } from "bun:test";
import { claudeArgs, claudeCommand, DEFAULT_CLAUDE_ARGS } from "../src/config";

const saved = process.env.ISSUE_RUNNER_CLAUDE;

afterEach(() => {
  if (saved === undefined) delete process.env.ISSUE_RUNNER_CLAUDE;
  else process.env.ISSUE_RUNNER_CLAUDE = saved;
});

describe("claudeCommand", () => {
  test("$ISSUE_RUNNER_CLAUDE wins over config, so a test's fake always runs", () => {
    process.env.ISSUE_RUNNER_CLAUDE = "/fake/claude";
    expect(claudeCommand({ claudeCommand: "/opt/claude" })).toBe("/fake/claude");
  });

  test("config claudeCommand comes next", () => {
    delete process.env.ISSUE_RUNNER_CLAUDE;
    expect(claudeCommand({ claudeCommand: "/opt/claude" })).toBe("/opt/claude");
  });

  test("falls back to claude on PATH", () => {
    delete process.env.ISSUE_RUNNER_CLAUDE;
    expect(claudeCommand({})).toBe(Bun.which("claude") ?? "claude");
  });
});

describe("claudeArgs", () => {
  test("config claudeArgs replace the unattended default", () => {
    expect(claudeArgs({})).toEqual(DEFAULT_CLAUDE_ARGS);
    expect(claudeArgs({ claudeArgs: ["--model", "opus"] })).toEqual(["--model", "opus"]);
  });
});
