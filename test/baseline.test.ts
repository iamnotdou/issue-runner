import { describe, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { baselineBlock, baselineDir, baselineWorktree, parseBaseline } from "../src/baseline";
import type { RepoContext } from "../src/repo";

const sh = (cmd: string[], cwd: string): string => {
  const r = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
};

/** A repo whose base has a broken `lint` and a passing `test`, and a fix branch in its own worktree. */
const sandbox = (config: Record<string, unknown>) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ir-baseline-")));
  const root = join(dir, "repo");
  mkdirSync(root);
  const git = (...a: string[]): string =>
    sh(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], root);
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "lint.sh"), "echo 'old.ts: unused variable'; exit 1\n");
  writeFileSync(join(root, "test.sh"), "echo ok\n");
  git("add", ".");
  git("commit", "-q", "-m", "base");
  const sha = git("rev-parse", "HEAD");
  const home = join(dir, "home");
  const worktree = join(home, "worktrees", "issue-1");
  git("worktree", "add", "-q", "-b", "fix/issue-1", worktree);
  writeFileSync(join(worktree, "test.sh"), "echo broke it; exit 1\n");
  const repo = {
    root,
    slug: "o/r",
    home,
    worktreesDir: join(home, "worktrees"),
    defaultBranch: "main",
    config,
  } as unknown as RepoContext;
  const run = (): string => {
    const script = join(dir, "baseline.zsh");
    writeFileSync(script, `cd '${worktree}'\n${baselineBlock(repo)}\necho "RESULTS=$ISSUE_RUNNER_BASELINE"\n`);
    return Bun.spawnSync(["zsh", script], { stdout: "pipe", stderr: "pipe" }).stdout.toString();
  };
  /** The results folder of the one base commit that was checked. */
  const resultsDir = (): string => {
    const name = readdirSync(baselineDir(repo)).find((n) => n.startsWith(sha));
    return join(baselineDir(repo), name ?? "none");
  };
  return { repo, sha, run, worktree, resultsDir };
};

describe("baseline checks", () => {
  test("parses result lines", () => {
    expect(parseBaseline("pass\tbun test\nfail\tbun run lint\nnoise\n")).toEqual([
      { check: "bun test", passed: true },
      { check: "bun run lint", passed: false },
    ]);
  });

  test("no checks, no baseline", () => {
    expect(baselineBlock({ config: {} } as unknown as RepoContext)).toBe("");
  });

  test("runs the checks on the base commit, not on the fix, and keeps each output", () => {
    const { repo, sha, run, resultsDir } = sandbox({ checks: ["sh lint.sh", "sh test.sh"] });
    const out = run();
    const dir = resultsDir();
    expect(out).toContain(`RESULTS=${dir}/results`);
    // test.sh fails in the fix's worktree but passes on the base; lint.sh was broken before the fix.
    expect(parseBaseline(readFileSync(join(dir, "results"), "utf8"))).toEqual([
      { check: "sh lint.sh", passed: false },
      { check: "sh test.sh", passed: true },
    ]);
    expect(readFileSync(join(dir, "check-1.log"), "utf8")).toContain("unused variable");
    expect(sh(["git", "rev-parse", "HEAD"], baselineWorktree(repo))).toBe(sha);
    expect(() => lstatSync(join(baselineDir(repo), "lock"))).toThrow();
  });

  test("a base commit is checked once, and again when the checks change", () => {
    const { repo, run, resultsDir } = sandbox({ checks: ["echo ran >> ../../ran; true"] });
    run();
    run();
    expect(readFileSync(join(repo.home, "ran"), "utf8")).toBe("ran\n");
    expect(existsSync(join(resultsDir(), "results"))).toBe(true);
    repo.config.checks = ["echo again >> ../../ran; true"];
    run();
    expect(readFileSync(join(repo.home, "ran"), "utf8")).toBe("ran\nagain\n");
  });

  test("the worktree deleted by hand is made again", () => {
    const { repo, sha, run } = sandbox({ checks: ["true"] });
    run();
    rmSync(baselineWorktree(repo), { recursive: true });
    repo.config.checks = ["true", "true"];
    expect(run()).not.toContain("baseline skipped");
    expect(sh(["git", "rev-parse", "HEAD"], baselineWorktree(repo))).toBe(sha);
  });

  test("setup failing on the base leaves no results, and does not stop the script", () => {
    const { repo, run, resultsDir } = sandbox({ setup: ["exit 4"], checks: ["true"] });
    const out = run();
    expect(out).toContain("baseline skipped: setup failed");
    expect(out).toContain("RESULTS=");
    expect(existsSync(join(resultsDir(), "results"))).toBe(false);
    expect(() => lstatSync(join(baselineDir(repo), "lock"))).toThrow();
  });

  test("a lock left by a dead run is taken over", () => {
    const { repo, run, resultsDir } = sandbox({ checks: ["true"] });
    mkdirSync(baselineDir(repo), { recursive: true });
    symlinkSync("999999", join(baselineDir(repo), "lock"));
    run();
    expect(existsSync(join(resultsDir(), "results"))).toBe(true);
    expect(() => lstatSync(join(baselineDir(repo), "lock"))).toThrow();
  });
});
