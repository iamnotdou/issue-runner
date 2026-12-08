// A message to a session arrives as it was written, whatever it starts with.
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { issueFiles, launcherScript } from "../src/launch";
import type { RepoContext } from "../src/repo";
import { typeLineCommand } from "../src/tmux";

describe("typing a line into a session", () => {
  test("the text comes after `--`, so a leading dash is text and not a tmux flag", () => {
    expect(typeLineCommand("=s:w", "- also update the changelog")).toEqual([
      "tmux",
      "send-keys",
      "-t",
      "=s:w",
      "-l",
      "--",
      "- also update the changelog",
    ]);
  });

  test("a message over several lines is typed as one", () => {
    expect(typeLineCommand("=s:w", "first\n  second\n\nthird").at(-1)).toBe("first second third");
  });
});

describe("resuming an ended session with a message", () => {
  /** Runs the fixer's launch script with a fake `claude` that writes down its arguments, one per line. */
  const argsFor = (message: string): string[] => {
    const dir = mkdtempSync(join(tmpdir(), "ir-send-"));
    const worktree = join(dir, "wt");
    mkdirSync(worktree);
    const claude = join(dir, "claude");
    writeFileSync(claude, `#!/bin/zsh\nprint -rl -- "$@" > ${dir}/args\n`);
    chmodSync(claude, 0o755);
    const repo = { root: dir, slug: "o/r", home: join(dir, "home"), config: { claudeCommand: claude } } as RepoContext;
    const f = issueFiles(repo, 1);
    mkdirSync(f.dir, { recursive: true });
    // $ISSUE_RUNNER_CLAUDE wins over the config (the sandbox recipe exports it): not while this script is written.
    const exported = process.env.ISSUE_RUNNER_CLAUDE;
    delete process.env.ISSUE_RUNNER_CLAUDE;
    writeFileSync(
      f.script,
      launcherScript({
        repo,
        number: 1,
        role: "fixer",
        skill: "investigate",
        worktree,
        sessionId: "s",
        resume: true,
        message,
      }).replace(/exec zsh -i/g, "exit 0"),
    );
    if (exported !== undefined) process.env.ISSUE_RUNNER_CLAUDE = exported;
    Bun.spawnSync(["zsh", f.script], { stdout: "ignore", stderr: "ignore" });
    return readFileSync(join(dir, "args"), "utf8").trimEnd().split("\n");
  };

  test("the message is the last argument, after `--`", () => {
    expect(argsFor("- also update the changelog").slice(-4)).toEqual([
      "--resume",
      "s",
      "--",
      "- also update the changelog",
    ]);
    expect(argsFor("it's --not a flag").at(-1)).toBe("it's --not a flag");
  });
});
