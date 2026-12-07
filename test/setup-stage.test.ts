import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { issueFiles, launcherScript } from "../src/launch";
import type { RepoContext } from "../src/repo";
import { elapsedOf, logTail, parseSetupStage } from "../src/setup-stage";

describe("setup stage", () => {
  test("parses `<stage>\\t<seconds>`", () => {
    expect(parseSetupStage("setup: bun install\t1700000000\n")).toEqual({
      stage: "setup: bun install",
      since: 1_700_000_000_000,
    });
    expect(parseSetupStage("")).toBeNull();
    expect(parseSetupStage("worktree\tsoon")).toBeNull();
  });

  test("elapsed reads as seconds, then minutes", () => {
    expect(elapsedOf(0, 8_000)).toBe("8s");
    expect(elapsedOf(0, 65_000)).toBe("1m05s");
    expect(elapsedOf(0, 12 * 60_000)).toBe("12m");
    expect(elapsedOf(5_000, 0)).toBe("0s");
  });

  test("log tail drops colour codes and keeps a progress bar's last drawing", () => {
    expect(logTail("\x1b[2mone\x1b[0m\n[1/3]\r[2/3]\r[3/3]\nthree\n\n", 2)).toBe("[3/3]\nthree");
  });
});

describe("launch script setup", () => {
  const sandbox = (setup: string[]): { repo: RepoContext; run: () => void } => {
    const dir = mkdtempSync(join(tmpdir(), "ir-setup-"));
    const worktree = join(dir, "wt");
    mkdirSync(worktree);
    const claude = join(dir, "claude");
    // The fake agent records whether setup was still marked as running when it started.
    writeFileSync(
      claude,
      `#!/bin/zsh\n[[ -e "$ISSUE_RUNNER_STAGE" ]] && echo yes > ${dir}/stage-at-start || echo no > ${dir}/stage-at-start\n`,
    );
    chmodSync(claude, 0o755);
    const repo = {
      root: dir,
      slug: "o/r",
      home: join(dir, "home"),
      config: { setup, claudeCommand: claude },
    } as unknown as RepoContext;
    const f = issueFiles(repo, 1);
    mkdirSync(f.dir, { recursive: true });
    const script = launcherScript({
      repo,
      number: 1,
      role: "fixer",
      skill: "fix",
      worktree,
      sessionId: "s",
      resume: false,
      message: "go",
    }).replace(/exec zsh -i/g, "exit 0");
    writeFileSync(f.script, script);
    return { repo, run: () => void Bun.spawnSync(["zsh", f.script], { stdout: "ignore", stderr: "ignore" }) };
  };

  test("logs every command and clears the stage before the agent starts", () => {
    const { repo, run } = sandbox(["echo hello", "echo world >&2"]);
    run();
    const f = issueFiles(repo, 1);
    expect(readFileSync(f.setupLog, "utf8")).toBe("▸ echo hello\nhello\n▸ echo world >&2\nworld\n");
    expect(existsSync(f.stage)).toBe(false);
    expect(readFileSync(join(repo.root, "stage-at-start"), "utf8").trim()).toBe("no");
    expect(existsSync(f.setupDone)).toBe(true);
  });

  test("a failing command blocks the issue and stops before the agent", () => {
    const { repo, run } = sandbox(["echo before", "exit 3", "echo never"]);
    run();
    const f = issueFiles(repo, 1);
    expect(readFileSync(f.status, "utf8").trim()).toBe("BLOCKED: setup failed: exit 3");
    expect(readFileSync(f.setupLog, "utf8")).toBe("▸ echo before\nbefore\n▸ exit 3\n");
    expect(existsSync(f.stage)).toBe(false);
    expect(existsSync(join(repo.root, "stage-at-start"))).toBe(false);
    expect(existsSync(f.setupDone)).toBe(false);
  });
});
