// The automation tick over several issues, against a throwaway home: no tmux, no GitHub.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { issueFiles, syncSessions } from "../src/launch";
import type { RepoContext } from "../src/repo";
import { getIssue, trackIssues, updateIssue } from "../src/state";

let dir: string;
let repo: RepoContext;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ir-tick-"));
  const home = join(dir, "home");
  repo = {
    root: dir,
    slug: "o/r",
    defaultBranch: "main",
    home,
    worktreesDir: join(home, "worktrees"),
    stateFile: join(home, "state.json"),
    tmuxSession: `ir-test-none-${process.pid}`,
    config: {},
  } as RepoContext;
  mkdirSync(home, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Tracks issue `n` as being fixed, with `status` as what its session wrote. */
const fixing = (n: number, status: string | null): void => {
  trackIssues(repo, [{ number: n, title: `Issue ${n}` }]);
  updateIssue(repo, n, { status: "fixing", skill: "fix" });
  const f = issueFiles(repo, n);
  mkdirSync(f.dir, { recursive: true });
  // A folder where the status line should be: reading it fails, on every tick.
  if (status === null) mkdirSync(f.status);
  else writeFileSync(f.status, status);
};

const problems = (): { issue?: number; text: string }[] =>
  readFileSync(join(repo.home, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { kind: string; issue?: number; text: string })
    .filter((e) => e.kind === "problem");

describe("the tick", () => {
  test("an issue that cannot be moved on does not stop the ones after it, and is said once", async () => {
    fixing(5, null);
    fixing(6, "BLOCKED: which database?\n");
    await syncSessions(repo);
    expect(getIssue(repo, 6).status).toBe("blocked");
    expect(getIssue(repo, 6).note).toBe("which database?");
    expect(getIssue(repo, 5).status).toBe("fixing");
    // It fails the same way again: still one event, and later issues still move.
    fixing(7, "BLOCKED: and this one?\n");
    await syncSessions(repo);
    expect(getIssue(repo, 7).status).toBe("blocked");
    const said = problems();
    expect(said).toHaveLength(1);
    expect(said[0]?.issue).toBe(5);
    expect(said[0]?.text).toContain("could not move on");
  });

  test("once it can be moved on again it is, and a failure after that is said again", async () => {
    fixing(8, null);
    await syncSessions(repo);
    const f = issueFiles(repo, 8);
    rmSync(f.status, { recursive: true });
    writeFileSync(f.status, "BLOCKED: fine now\n");
    await syncSessions(repo);
    expect(getIssue(repo, 8).status).toBe("blocked");
    expect(problems()).toHaveLength(1);
    // Being fixed again, and unreadable again: that is news.
    updateIssue(repo, 8, { status: "fixing" });
    rmSync(f.status);
    mkdirSync(f.status);
    await syncSessions(repo);
    await syncSessions(repo);
    expect(problems()).toHaveLength(2);
  });
});
