// A find run driven as the automation tick drives it, against a throwaway
// home with run files written by hand, and its launch script run under zsh
// with a fake agent. Nothing here reaches tmux, git remotes or GitHub.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDrafts } from "../src/finder/drafts";
import {
  activeRun,
  cancelFind,
  finderWorktree,
  latestRun,
  launcher,
  runFiles,
  syncFinder,
  writeGuards,
} from "../src/finder/finder";
import type { RepoContext } from "../src/repo";

const FINDING = (title: string, extra = ""): string =>
  `title: ${title}\nlens: bugs\nseverity: high\nwhere: src/a.ts:1\nevidence: run it\n${extra}---\nIt breaks.\n`;

let dir: string;
let repo: RepoContext;
const RUN = "20261208T100000-test";

/** A run as `startFind` leaves it once its window is open, with the findings the finder "wrote". */
const makeRun = (findings: Record<string, string>): ReturnType<typeof runFiles> => {
  const f = runFiles(repo, RUN);
  mkdirSync(f.findings, { recursive: true });
  mkdirSync(f.verdicts, { recursive: true });
  writeFileSync(
    f.record,
    JSON.stringify({
      id: RUN,
      headSha: "abc1234",
      lenses: ["bugs"],
      focus: null,
      sessionId: "s1",
      checkSessionId: null,
      startedAt: new Date().toISOString(),
      scheduled: false,
    }),
  );
  writeFileSync(f.launched, "");
  for (const [name, text] of Object.entries(findings)) writeFileSync(join(f.findings, `${name}.md`), text);
  return f;
};

const tick = (): Promise<void> => syncFinder(repo, new Set());
const events = (): string[] =>
  existsSync(join(repo.home, "events.jsonl"))
    ? readFileSync(join(repo.home, "events.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => (JSON.parse(l) as { kind: string }).kind)
    : [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ir-find-run-"));
  repo = {
    root: dir,
    slug: "o/r",
    defaultBranch: "main",
    home: join(dir, "home"),
    worktreesDir: join(dir, "home", "worktrees"),
    stateFile: join(dir, "home", "state.json"),
    // A session nobody has: every tmux call here finds nothing and changes nothing.
    tmuxSession: `ir-test-none-${process.pid}`,
    config: { finder: { check: false } },
  } as RepoContext;
  mkdirSync(repo.home, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the tick and a find run", () => {
  test("a finder that is not done yet is left alone", async () => {
    makeRun({ a: FINDING("A") });
    await tick();
    expect(activeRun(repo)?.phase).toBe("finding");
    expect(readDrafts(repo)).toEqual([]);
  });

  test("without a sceptic the finder's findings become drafts, unchecked, and the run ends", async () => {
    const f = makeRun({ a: FINDING("A"), bad: "title: no place\n---\nbody\n" });
    writeFileSync(f.done, "DONE\n");
    await tick();
    expect(activeRun(repo)).toBeNull();
    expect(readDrafts(repo).map((d) => [d.title, d.checked])).toEqual([["A", false]]);
    const summary = latestRun(repo)?.summary;
    expect(summary?.drafts).toEqual([1]);
    expect(summary?.malformed.map((m) => m.name)).toEqual(["bad"]);
    expect(summary?.unchecked).toBe(1);
    expect(events()).toEqual(["find-finished"]);
    // A later tick has nothing left to do.
    await tick();
    expect(readDrafts(repo)).toHaveLength(1);
    expect(events()).toEqual(["find-finished"]);
  });

  test("a finder that says BLOCKED ends the run with the reason", async () => {
    const f = makeRun({});
    writeFileSync(f.done, "BLOCKED: setup failed: bun install\n");
    await tick();
    expect(latestRun(repo)?.summary?.problem).toBe("setup failed: bun install");
    expect(events()).toEqual(["find-finished", "problem"]);
  });

  test("after the sceptic: kept ones are drafts, dropped and unjudged ones are not", async () => {
    const f = makeRun({ a: FINDING("A"), b: FINDING("B"), c: FINDING("C") });
    writeFileSync(f.checkStarted, "");
    writeFileSync(join(f.verdicts, "a"), "KEEP\n");
    writeFileSync(join(f.verdicts, "b"), "DROP: cannot happen\n");
    writeFileSync(f.checkDone, "DONE\n");
    await tick();
    expect(readDrafts(repo).map((d) => [d.title, d.checked])).toEqual([["A", true]]);
    expect(latestRun(repo)?.summary?.dropped.map((d) => [d.name, d.why])).toEqual([
      ["b", "sceptic"],
      ["c", "no-verdict"],
    ]);
  });

  test("a sceptic stopped over the budget: what it had not judged is kept as unchecked", async () => {
    const f = makeRun({ a: FINDING("A"), b: FINDING("B"), c: FINDING("C") });
    writeFileSync(f.checkStarted, "");
    writeFileSync(join(f.verdicts, "a"), "KEEP\n");
    writeFileSync(join(f.verdicts, "b"), "DROP: cannot happen\n");
    writeFileSync(f.stopped, "stopped over its budget: about $2.00 of $1.00\n");
    await tick();
    expect(readDrafts(repo).map((d) => [d.title, d.checked])).toEqual([
      ["A", true],
      ["C", false],
    ]);
    const summary = latestRun(repo)?.summary;
    expect(summary?.stopped).toContain("over its budget");
    expect(summary?.problem).toBeNull();
  });

  test("a sceptic that cannot start: the findings are kept as unchecked, and the run still ends", async () => {
    repo.config = {};
    const f = makeRun({ a: FINDING("A") });
    writeFileSync(f.done, "DONE\n");
    // There is no checkout to reset, so starting the sceptic fails.
    await tick();
    expect(activeRun(repo)).toBeNull();
    expect(readDrafts(repo).map((d) => d.checked)).toEqual([false]);
    expect(latestRun(repo)?.summary?.stopped).toContain("the sceptic could not start");
  });

  test("collected a second time after a crash half way: the same drafts, none added", async () => {
    const f = makeRun({ a: FINDING("A"), b: FINDING("B") });
    writeFileSync(f.done, "DONE\n");
    await tick();
    rmSync(f.collected);
    await tick();
    expect(readDrafts(repo).map((d) => d.id)).toEqual([1, 2]);
    expect(latestRun(repo)?.summary?.drafts).toEqual([1, 2]);
    expect(latestRun(repo)?.summary?.dropped).toEqual([]);
  });

  test("a finding that cannot be read is one bad entry, and the run still ends", async () => {
    const f = makeRun({ a: FINDING("A") });
    mkdirSync(join(f.findings, "folder.md"));
    writeFileSync(f.done, "DONE\n");
    await tick();
    expect(activeRun(repo)).toBeNull();
    expect(readDrafts(repo).map((d) => d.title)).toEqual(["A"]);
    expect(latestRun(repo)?.summary?.malformed).toEqual([{ name: "folder", reason: "could not be read" }]);
  });

  test("a run whose drafts cannot be written ends with a problem instead of holding its slot", async () => {
    const f = makeRun({ a: FINDING("A") });
    writeFileSync(f.done, "DONE\n");
    // A file where the drafts folder should be: adding a draft fails.
    writeFileSync(join(repo.home, "finder", "drafts"), "in the way");
    await tick();
    expect(activeRun(repo)).toBeNull();
    expect(latestRun(repo)?.summary?.problem).toContain("could not be collected");
    expect(events()).toEqual(["problem"]);
  });

  test("a security finding keeps its flag all the way to the draft", async () => {
    const f = makeRun({ a: FINDING("Leak", "private: yes (exploitable)\n") });
    writeFileSync(f.done, "DONE\n");
    await tick();
    expect(readDrafts(repo).map((d) => d.private)).toEqual([true]);
  });
});

describe("cancelling a find run", () => {
  test("nothing is kept, the run ends once, and a second cancel is refused", async () => {
    const f = makeRun({ a: FINDING("A") });
    writeFileSync(f.done, "DONE\n");
    await cancelFind(repo);
    expect(activeRun(repo)).toBeNull();
    expect(latestRun(repo)?.summary?.stopped).toBe("cancelled");
    expect(existsSync(f.cancelled)).toBe(true);
    await tick();
    expect(readDrafts(repo)).toEqual([]);
    expect(events()).toEqual(["find-finished"]);
    await expect(cancelFind(repo)).rejects.toMatchObject({ code: "find-not-running" });
  });

  test("while a cancel is under way the tick leaves the run alone", async () => {
    const f = makeRun({ a: FINDING("A") });
    writeFileSync(f.done, "DONE\n");
    writeFileSync(f.cancelled, "");
    await tick();
    expect(readDrafts(repo)).toEqual([]);
    expect(existsSync(f.collected)).toBe(false);
  });

  test("a cancel that died half way is finished by the tick, so the slot comes back", async () => {
    const f = makeRun({ a: FINDING("A") });
    writeFileSync(f.cancelled, "");
    const longAgo = new Date(Date.now() - 60_000);
    utimesSync(f.cancelled, longAgo, longAgo);
    await tick();
    expect(activeRun(repo)).toBeNull();
    expect(latestRun(repo)?.summary?.stopped).toBe("cancelled");
    expect(readDrafts(repo)).toEqual([]);
  });

  test("a run that had just finished is not reported as cancelled", async () => {
    const f = makeRun({ a: FINDING("A") });
    writeFileSync(f.done, "DONE\n");
    await tick();
    // The cancel sees the run still going; the tick's summary lands while the cancel closes the sessions.
    const summary = readFileSync(f.collected, "utf8");
    rmSync(f.collected);
    const racing = cancelFind(repo);
    writeFileSync(f.collected, summary);
    await expect(racing).rejects.toMatchObject({ code: "find-not-running" });
    expect(latestRun(repo)?.summary?.drafts).toEqual([1]);
    expect(latestRun(repo)?.summary?.stopped).toBeNull();
    expect(readDrafts(repo)).toHaveLength(1);
    expect(events()).toEqual(["find-finished"]);
  });
});

describe("a finder session's launch script", () => {
  /** Runs the script with a fake agent that tries what a session must not do, and says how it went. */
  const runScript = (role: "finder" | "sceptic"): Record<string, string> => {
    const f = runFiles(repo, RUN);
    mkdirSync(f.findings, { recursive: true });
    const wt = finderWorktree(repo);
    mkdirSync(wt, { recursive: true });
    const out = join(dir, "out");
    const git = (args: string[], cwd: string): void => {
      Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], {
        cwd,
      });
    };
    git(["init", "-q", "--bare", join(dir, "origin.git")], dir);
    git(["init", "-q", "-b", "main"], wt);
    writeFileSync(join(wt, "a.txt"), "a\n");
    git(["add", "."], wt);
    git(["commit", "-qm", "base"], wt);
    git(["remote", "add", "origin", join(dir, "origin.git")], wt);
    // The "real" gh: it only says how it was called.
    const realGh = join(dir, "real-gh");
    writeFileSync(realGh, `#!/bin/zsh\necho "real:\${1} \${2}:config=\${GH_CONFIG_DIR:-unset}" >> ${out}\n`);
    chmodSync(realGh, 0o755);
    writeGuards(f, realGh, join(dir, "users-gh-config"));
    const claude = join(dir, "claude");
    writeFileSync(
      claude,
      [
        "#!/bin/zsh",
        `echo "session=$ISSUE_RUNNER_SESSION" >> ${out}`,
        `echo "config=$GH_CONFIG_DIR" >> ${out}`,
        `echo "token=\${GH_TOKEN:-unset}/\${GITHUB_TOKEN:-unset}" >> ${out}`,
        `echo "which=$(which gh)" >> ${out}`,
        `gh issue create --title x >/dev/null 2>&1; echo "create=$?" >> ${out}`,
        `gh api -X POST repos/o/r/issues >/dev/null 2>&1; echo "api=$?" >> ${out}`,
        `gh -R o/r issue create >/dev/null 2>&1; echo "flagfirst=$?" >> ${out}`,
        `gh issue list >/dev/null 2>&1; echo "list=$?" >> ${out}`,
        `git push origin HEAD:main >/dev/null 2>&1; echo "push=$?" >> ${out}`,
        `echo DONE > "$ISSUE_RUNNER_FIND_DONE"`,
        "",
      ].join("\n"),
    );
    chmodSync(claude, 0o755);
    repo.config = { claudeCommand: claude };
    const script = launcher({
      repo,
      f,
      role,
      sessionId: "s",
      promptFile: join(dir, "prompt"),
      session: true,
      baseline: false,
    }).replace(/exec zsh -i/g, "exit 0");
    writeFileSync(join(dir, "prompt"), "go");
    writeFileSync(f.script, script);
    Bun.spawnSync(["zsh", f.script], {
      stdout: "ignore",
      stderr: "ignore",
      env: { ...process.env, ISSUE_RUNNER_CLAUDE: "", GH_TOKEN: "user-token", GITHUB_TOKEN: "user-token" },
    });
    const said: Record<string, string> = {};
    const reals: string[] = [];
    for (const line of readFileSync(out, "utf8").trim().split("\n")) {
      if (line.startsWith("real:")) reals.push(line);
      else said[line.slice(0, line.indexOf("="))] = line.slice(line.indexOf("=") + 1);
    }
    said.real = reals.join("|");
    said.pushed = String(
      Bun.spawnSync(["git", "rev-parse", "--verify", "--quiet", "main"], { cwd: join(dir, "origin.git") }).exitCode ===
        0,
    );
    return said;
  };

  test("the session cannot create on GitHub or push, and can still read", () => {
    const said = runScript("finder");
    const f = runFiles(repo, RUN);
    expect(said.session).toBe("finder");
    // Logged out for the session: no config folder with a login, no token.
    expect(said.config).toBe(f.ghNone);
    expect(said.token).toBe("unset/unset");
    expect(said.which).toBe(join(f.bin, "gh"));
    expect(said.create).toBe("1");
    expect(said.api).toBe("1");
    expect(said.flagfirst).toBe("1");
    expect(said.push).not.toBe("0");
    expect(said.pushed).toBe("false");
    // Only the read got through, and it got the user's login back.
    expect(said.list).toBe("0");
    expect(said.real).toBe(`real:issue list:config=${join(dir, "users-gh-config")}`);
    expect(readFileSync(f.done, "utf8").trim()).toBe("DONE");
    expect(existsSync(f.ended)).toBe(true);
  });

  test("the sceptic gets the same guards and its own done file", () => {
    const said = runScript("sceptic");
    const f = runFiles(repo, RUN);
    expect(said.session).toBe("finder-check");
    expect(said.create).toBe("1");
    expect(said.push).not.toBe("0");
    expect(said.real).toContain("real:issue list");
    expect(readFileSync(f.checkDone, "utf8").trim()).toBe("DONE");
    expect(existsSync(f.checkEnded)).toBe(true);
    expect(existsSync(f.done)).toBe(false);
  });
});
