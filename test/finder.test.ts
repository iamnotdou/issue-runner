import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acceptRates,
  addDrafts,
  draftContent,
  draftFile,
  getDraft,
  knownFingerprints,
  knownList,
  markOpened,
  markRejected,
  OPENED_CHECK_KNOWN_MS,
  pendingDrafts,
  readDrafts,
} from "../src/finder/drafts";
import type { Finding } from "../src/finder/finding";
import {
  checkFindings,
  draftMarkdown,
  fingerprint,
  parseCheckVerdict,
  parseFinding,
  selectDrafts,
  splitDraft,
} from "../src/finder/finding";
import { buildFinderPrompt, buildScepticPrompt, claimOf } from "../src/finder/prompts";
import type { RepoContext } from "../src/repo";

const FILE = `title: Session ids collide when two runs start in the same second
lens: bugs
severity: high
where: src/launch.ts:120, src/state.ts:40
evidence: start two issues in one tick;
  both get the same window name
private: no
---
Two fixers started in the same tick share a window.

It should not happen.
`;

const finding = (over: Partial<Finding> = {}): Finding => ({
  name: "a",
  title: "Something is wrong",
  lens: "bugs",
  severity: "medium",
  where: ["src/a.ts:1"],
  evidence: "run it",
  private: false,
  body: "It breaks.",
  ...over,
});

describe("parseFinding", () => {
  test("reads the header, a value over several lines, and the body", () => {
    const parsed = parseFinding("ids", FILE);
    expect(parsed).toEqual({
      ok: true,
      finding: {
        name: "ids",
        title: "Session ids collide when two runs start in the same second",
        lens: "bugs",
        severity: "high",
        where: ["src/launch.ts:120", "src/state.ts:40"],
        evidence: "start two issues in one tick;\nboth get the same window name",
        private: false,
        body: "Two fixers started in the same tick share a window.\n\nIt should not happen.",
      },
    });
  });

  test("severity defaults to medium; private is yes or true", () => {
    const text = FILE.replace("severity: high\n", "").replace("private: no", "private: YES");
    const parsed = parseFinding("x", text);
    expect(parsed.ok && parsed.finding.severity).toBe("medium");
    expect(parsed.ok && parsed.finding.private).toBe(true);
  });

  test.each([
    ["no `---` line", FILE.replace("---\n", "")],
    ["no title", FILE.replace(/^title:.*\n/, "")],
    ["unknown lens", FILE.replace("lens: bugs", "lens: vibes")],
    ["unknown severity", FILE.replace("severity: high", "severity: urgent")],
    ["no `path:line`", FILE.replace("where: src/launch.ts:120, src/state.ts:40", "where: the launcher")],
    ["no evidence", FILE.replace(/evidence:[\s\S]*?private/, "private")],
    ["no body", FILE.replace(/---[\s\S]*$/, "---\n")],
  ])("refuses a finding with %s", (reason, text) => {
    const parsed = parseFinding("x", text);
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.reason).toContain(reason);
  });

  test("a `key: value` line inside the evidence stays evidence", () => {
    const text = FILE.replace("  both get the same window name", "error: duplicate window\nnote: seen twice");
    const parsed = parseFinding("x", text);
    expect(parsed.ok && parsed.finding.evidence).toBe(
      "start two issues in one tick;\nerror: duplicate window\nnote: seen twice",
    );
    expect(parsed.ok && parsed.finding.private).toBe(false);
  });

  test.each([
    ["yes (exploitable)"],
    ["Yes."],
    ["`yes`"],
    ["true"],
    ["probably"],
    ["yes\nlabels: security"],
    ["yes\nconfidence: high"],
  ])("a security finding stays one however it is written: private: %s", (value) => {
    const parsed = parseFinding("x", FILE.replace("private: no", `private: ${value}`));
    expect(parsed.ok && parsed.finding.private).toBe(true);
  });

  test("private is no only when it says no, or says nothing", () => {
    for (const value of ["no", "No", "false", "no."]) {
      const parsed = parseFinding("x", FILE.replace("private: no", `private: ${value}`));
      expect(parsed.ok && parsed.finding.private).toBe(false);
    }
    const absent = parseFinding("x", FILE.replace("private: no\n", ""));
    expect(absent.ok && absent.finding.private).toBe(false);
  });

  test("a `private: yes` line that fell below the `---` line still counts", () => {
    const text = FILE.replace(
      "  both get the same window name\nprivate: no\n---",
      "---\nboth get it\nprivate: yes\n---",
    );
    const parsed = parseFinding("x", text);
    expect(parsed.ok && parsed.finding.private).toBe(true);
  });

  test("a stray line after the title or the severity is not glued onto it", () => {
    const text = FILE.replace("lens: bugs", "confidence: high\nlens: bugs").replace(
      "severity: high",
      "severity: high\nreviewed: twice",
    );
    const parsed = parseFinding("x", text);
    expect(parsed.ok && parsed.finding.title).toBe("Session ids collide when two runs start in the same second");
    expect(parsed.ok && parsed.finding.severity).toBe("high");
  });

  test("written as front matter, with a `---` line above the header too", () => {
    const parsed = parseFinding("x", `\n---\n${FILE}`);
    expect(parsed.ok && parsed.finding.title).toContain("Session ids");
    expect(parsed.ok && parsed.finding.body).toContain("It should not happen.");
  });

  test("a header-looking line in the body is body", () => {
    const parsed = parseFinding("x", `${FILE}\nnote: this is prose\n`);
    expect(parsed.ok && parsed.finding.body).toContain("note: this is prose");
    expect(parsed.ok && parsed.finding.title).toContain("Session ids");
  });
});

describe("fingerprint", () => {
  test("the same title and file, whatever the line, case or punctuation", () => {
    expect(fingerprint(finding({ title: "Crash on empty input!", where: ["src/a.ts:10"] }))).toBe(
      fingerprint(finding({ title: "crash on  empty input", where: ["src/a.ts:99-120"] })),
    );
  });

  test("another file or lens is another finding", () => {
    const a = fingerprint(finding());
    expect(fingerprint(finding({ where: ["src/b.ts:1"] }))).not.toBe(a);
    expect(fingerprint(finding({ lens: "docs" }))).not.toBe(a);
  });

  test("a failing check is its command", () => {
    expect(fingerprint(finding({ lens: "checks", title: "whatever", where: [], evidence: "bun run lint" }))).toBe(
      "checks:bun run lint",
    );
  });
});

describe("parseCheckVerdict", () => {
  test("KEEP, DROP with its reason, anything else is no verdict", () => {
    expect(parseCheckVerdict("KEEP\n")).toEqual({ keep: true });
    expect(parseCheckVerdict("keep: confirmed")).toEqual({ keep: true });
    expect(parseCheckVerdict("DROP: cannot happen, the caller checks it")).toEqual({
      keep: false,
      reason: "cannot happen, the caller checks it",
    });
    expect(parseCheckVerdict("DROP duplicate of #12\nmore")).toEqual({ keep: false, reason: "duplicate of #12" });
    expect(parseCheckVerdict("DROP")).toEqual({ keep: false, reason: "no reason given" });
    expect(parseCheckVerdict("KEEPER")).toBeNull();
    expect(parseCheckVerdict("looks fine")).toBeNull();
    expect(parseCheckVerdict("")).toBeNull();
  });
});

describe("checkFindings", () => {
  test("one finding per failing check, with the end of its log", () => {
    const found = checkFindings(
      [
        { check: "bun run lint", passed: false },
        { check: "bun run typecheck", passed: true },
      ],
      (n) => (n === 1 ? "line 1\nerror: bad ``` thing\n" : null),
    );
    expect(found.map((f) => f.name)).toEqual(["check-1"]);
    expect(found[0]?.lens).toBe("checks");
    expect(found[0]?.evidence).toBe("bun run lint");
    expect(found[0]?.body).toContain("error: bad ''' thing");
  });

  test("no log, still a finding", () => {
    expect(checkFindings([{ check: "make test", passed: false }], () => null)[0]?.body).toBe(
      "Running `make test` on a clean checkout of the base branch fails.",
    );
  });
});

describe("selectDrafts", () => {
  test("drops what is known, what the sceptic dropped and what it said nothing about", () => {
    const { keep, dropped } = selectDrafts({
      findings: [
        finding({ name: "a", title: "Known already" }),
        finding({ name: "b", title: "Dropped" }),
        finding({ name: "c", title: "Silent" }),
        finding({ name: "d", title: "Kept" }),
      ],
      known: new Set([fingerprint(finding({ title: "Known already" }))]),
      verdicts: { a: { keep: true }, b: { keep: false, reason: "not reachable" }, c: null, d: { keep: true } },
      max: 5,
    });
    expect(keep.map((f) => f.name)).toEqual(["d"]);
    expect(dropped.map((d) => [d.name, d.why])).toEqual([
      ["a", "duplicate"],
      ["b", "sceptic"],
      ["c", "no-verdict"],
    ]);
    expect(dropped[1]?.reason).toBe("not reachable");
  });

  test("a failing check needs no verdict; without a sceptic nothing is dropped for one", () => {
    const check = finding({ name: "check-1", lens: "checks", where: [], evidence: "bun run lint" });
    expect(selectDrafts({ findings: [check], known: new Set(), verdicts: {}, max: 5 }).keep).toHaveLength(1);
    expect(selectDrafts({ findings: [finding()], known: new Set(), verdicts: null, max: 5 }).keep).toHaveLength(1);
  });

  test("the cap comes after the sceptic, the most severe first, in the order written", () => {
    const findings = [
      finding({ name: "low", title: "Low", severity: "low" }),
      finding({ name: "gone", title: "Gone", severity: "high" }),
      finding({ name: "med-1", title: "Medium one" }),
      finding({ name: "high", title: "High", severity: "high" }),
      finding({ name: "med-2", title: "Medium two" }),
    ];
    const verdicts = Object.fromEntries(
      findings.map((f) => [
        f.name,
        f.name === "gone" ? { keep: false as const, reason: "no" } : { keep: true as const },
      ]),
    );
    const { keep, dropped } = selectDrafts({ findings, known: new Set(), verdicts, max: 3 });
    expect(keep.map((f) => f.name)).toEqual(["high", "med-1", "med-2"]);
    expect(dropped.filter((d) => d.why === "cap").map((d) => d.name)).toEqual(["low"]);
  });

  test("a sceptic that was cut short: what it had not judged is kept, what it dropped is not", () => {
    const { keep, dropped } = selectDrafts({
      findings: [
        finding({ name: "a", title: "A" }),
        finding({ name: "b", title: "B" }),
        finding({ name: "c", title: "C" }),
      ],
      known: new Set(),
      verdicts: { a: { keep: true }, b: { keep: false, reason: "no" }, c: null },
      max: 5,
      keepUnjudged: true,
    });
    expect(keep.map((f) => f.name)).toEqual(["a", "c"]);
    expect(dropped.map((d) => d.why)).toEqual(["sceptic"]);
  });

  test("the same finding twice in one run is kept once", () => {
    const { keep, dropped } = selectDrafts({
      findings: [finding({ name: "a" }), finding({ name: "b" })],
      known: new Set(),
      verdicts: null,
      max: 5,
    });
    expect(keep.map((f) => f.name)).toEqual(["a"]);
    expect(dropped.map((d) => d.why)).toEqual(["duplicate"]);
  });
});

describe("a draft's markdown", () => {
  test("goes out as title and body, and comes back the same", () => {
    const md = draftMarkdown(finding({ title: "Crash on empty input", where: ["src/a.ts:3", "src/b.ts:9"] }));
    const back = splitDraft(md);
    expect(back?.title).toBe("Crash on empty input");
    expect(back?.body).toContain("It breaks.");
    expect(back?.body).toContain("- `src/a.ts:3`");
    expect(back?.body).toContain("## Evidence\n\nrun it");
  });

  test("a failing check has no Where or Evidence section", () => {
    const md = draftMarkdown(finding({ lens: "checks", where: [], evidence: "bun run lint" }));
    expect(md).not.toContain("## Where");
    expect(md).not.toContain("## Evidence");
  });

  test("a file without a `# title` line or without a body has nothing to open", () => {
    expect(splitDraft("no heading\n\nbody")).toBeNull();
    expect(splitDraft("# Only a title\n\n")).toBeNull();
    expect(splitDraft("\n\n# Title\nbody")).toEqual({ title: "Title", body: "body" });
  });
});

describe("the draft store", () => {
  let home: string;
  let repo: RepoContext;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "ir-finder-"));
    repo = { home, slug: "o/r" } as RepoContext;
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  test("adds drafts with rising ids, and the same run and finding only once", () => {
    const first = addDrafts(repo, "run1", [finding({ name: "a" }), finding({ name: "b", title: "Other" })], true);
    expect(first.map((d) => d.id)).toEqual([1, 2]);
    // Collected a second time: the same draft comes back, none is added.
    expect(addDrafts(repo, "run1", [finding({ name: "a" })], true).map((d) => d.id)).toEqual([1]);
    expect(knownFingerprints(repo, "run1").size).toBe(0);
    expect(addDrafts(repo, "run2", [finding({ name: "a", title: "Third" })], false).map((d) => d.id)).toEqual([3]);
    expect(readDrafts(repo).map((d) => [d.id, d.checked])).toEqual([
      [1, true],
      [2, true],
      [3, false],
    ]);
    expect(readFileSync(draftFile(repo, 1), "utf8")).toStartWith("# Something is wrong\n");
  });

  test("checked is per finding when the sceptic judged only some", () => {
    const drafts = addDrafts(
      repo,
      "r",
      [finding({ name: "a", title: "A" }), finding({ name: "b", title: "B" })],
      (f) => f.name === "a",
    );
    expect(drafts.map((d) => d.checked)).toEqual([true, false]);
  });

  test("a failing check opened long ago may be reported again; a rejected one stays known", () => {
    const check = (name: string, cmd: string) => finding({ name, lens: "checks", where: [], evidence: cmd });
    const [opened, rejected] = addDrafts(
      repo,
      "r",
      [check("check-1", "bun test"), check("check-2", "bun lint")],
      false,
    );
    if (!opened || !rejected) throw new Error("two drafts expected");
    markOpened(repo, opened, { number: 5, url: "u" });
    markRejected(repo, rejected, "flaky on purpose");
    const then = Date.now();
    expect(knownFingerprints(repo, undefined, then)).toEqual(new Set(["checks:bun test", "checks:bun lint"]));
    expect(knownFingerprints(repo, undefined, then + OPENED_CHECK_KNOWN_MS + 60_000)).toEqual(
      new Set(["checks:bun lint"]),
    );
  });

  test("a failing check counts as checked without a sceptic", () => {
    const [d] = addDrafts(repo, "r", [finding({ name: "check-1", lens: "checks", where: [], evidence: "x" })], false);
    expect(d?.checked).toBe(true);
  });

  test("a pending draft shows the title its file has now", () => {
    addDrafts(repo, "r", [finding()], true);
    writeFileSync(draftFile(repo, 1), "# A better title\n\nThe body.\n");
    expect(getDraft(repo, 1).title).toBe("A better title");
    expect(draftContent(repo, 1)).toEqual({ title: "A better title", body: "The body." });
  });

  test("rejected and opened drafts stop being pending but stay known", () => {
    const [a, b, c] = addDrafts(
      repo,
      "r",
      [finding({ name: "a", title: "A" }), finding({ name: "b", title: "B" }), finding({ name: "c", title: "C" })],
      true,
    );
    if (!a || !b || !c) throw new Error("three drafts expected");
    markRejected(repo, a, "  not a  bug\n really ");
    markOpened(repo, b, { number: 12, url: "https://github.com/o/r/issues/12" });
    expect(pendingDrafts(repo).map((d) => d.id)).toEqual([3]);
    expect(getDraft(repo, 1).rejectedNote).toBe("not a bug really");
    expect(getDraft(repo, 2).issue?.number).toBe(12);
    expect(knownFingerprints(repo).size).toBe(3);
    expect(acceptRates(readDrafts(repo))).toEqual({
      all: { opened: 1, rejected: 1 },
      byLens: { bugs: { opened: 1, rejected: 1 } },
    });
  });

  test("a draft that is not there says so", () => {
    expect(() => getDraft(repo, 9)).toThrow("no draft 9");
  });

  test("the known list names open issues, waiting drafts and rejections with why", () => {
    const [a, b] = addDrafts(repo, "r", [finding({ name: "a", title: "A" }), finding({ name: "b", title: "B" })], true);
    if (!a || !b) throw new Error("two drafts expected");
    markRejected(repo, a, "by design");
    const text = knownList({ issues: [{ number: 7, title: "Old bug" }], drafts: readDrafts(repo) });
    expect(text).toContain("- #7: Old bug");
    expect(text).toContain("- draft 2: B (src/a.ts:1)");
    expect(text).toContain("- draft 1: A (src/a.ts:1) — rejected because: by design");
    expect(knownList({ issues: null, drafts: [] })).toContain("could not be listed");
  });
});

describe("prompts", () => {
  const repo = { slug: "o/r", defaultBranch: "main" } as RepoContext;

  test("the finder is told its lenses, the format and to write nothing", () => {
    const text = buildFinderPrompt({
      repo,
      headSha: "abcdef1234567",
      lenses: ["bugs", "checks", "docs"],
      focus: "the auth folder",
      max: 5,
      skill: false,
    });
    expect(text).toContain("**bugs**");
    expect(text).toContain("**docs**");
    expect(text).not.toContain("**tests**");
    expect(text).toContain("lens: <bugs | docs>");
    expect(text).toContain("the auth folder");
    expect(text).toContain("at most 10 findings");
    expect(text).toContain("$ISSUE_RUNNER_FINDINGS");
    expect(text).toContain("Do NOT edit, commit or push");
    // Numbered without a gap, with or without the checks rule.
    expect(text).toMatch(/\n8\. Do NOT edit/);
    const without = buildFinderPrompt({ repo, headSha: "abc", lenses: ["bugs"], focus: null, max: 5, skill: false });
    expect(without).toMatch(/\n7\. Do NOT edit/);
    expect(without).not.toContain("$ISSUE_RUNNER_BASELINE");
  });

  test("with a find-issues skill the lens text gives way, the format stays", () => {
    const text = buildFinderPrompt({ repo, headSha: "abc", lenses: ["bugs"], focus: null, max: 5, skill: true });
    expect(text).toContain("`find-issues` skill");
    expect(text).not.toContain("**bugs**");
    expect(text).toContain("$ISSUE_RUNNER_FIND_DONE");
  });

  test("the sceptic gets the claim, not the finder's reasoning", () => {
    const claim = claimOf(finding({ name: "ids", body: "A long argument." }));
    expect(claim).toContain("## ids");
    expect(claim).not.toContain("A long argument.");
    const text = buildScepticPrompt({ repo, headSha: "abc", claimsFile: "/x/claims.md", names: ["ids", "b"] });
    expect(text).toContain("`ids`, `b`");
    expect(text).toContain("$ISSUE_RUNNER_VERDICTS");
    expect(text).toContain("DROP duplicate of");
  });
});

describe("opening and rejecting through the operations", () => {
  let home: string;
  let repo: RepoContext;
  const said: string[] = [];
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "ir-finder-op-"));
    repo = { home, slug: "o/r", root: home, defaultBranch: "main", config: {}, isPrivate: false } as RepoContext;
    said.length = 0;
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  const io = (ask: (q: string) => Promise<boolean>) => ({
    ask,
    say: (r: { message: string }) => void said.push(r.message),
  });

  test("a draft edited while the question is open is not sent unseen", async () => {
    addDrafts(repo, "r", [finding()], true);
    const edit = async (question: string): Promise<boolean> => {
      expect(question).toContain("Something is wrong");
      expect(question).toContain("It breaks.");
      writeFileSync(draftFile(repo, 1), "# Something else entirely\n\nNew text.\n");
      return true;
    };
    const { openDrafts } = await import("../src/operations");
    await expect(openDrafts(repo, [1], false, io(edit))).rejects.toMatchObject({ code: "draft-changed" });
    expect(getDraft(repo, 1).status).toBe("pending");
  });

  test("saying no opens nothing; a security finding is refused before any question", async () => {
    addDrafts(repo, "r", [finding({ name: "a" }), finding({ name: "b", title: "Leak", private: true })], true);
    const { openDrafts } = await import("../src/operations");
    await openDrafts(
      repo,
      [1],
      false,
      io(async () => false),
    );
    expect(said).toEqual(["draft 1: not opened"]);
    let asked = false;
    const ask = async (): Promise<boolean> => {
      asked = true;
      return true;
    };
    await expect(openDrafts(repo, [2], false, io(ask))).rejects.toMatchObject({ code: "draft-private" });
    expect(asked).toBe(false);
    expect(pendingDrafts(repo)).toHaveLength(2);
  });

  test("rejecting records the reason, and the list shows the rate", async () => {
    addDrafts(repo, "r", [finding()], true);
    const { rejectDrafts, draftList } = await import("../src/operations");
    rejectDrafts(
      repo,
      [1],
      "by design",
      io(async () => true),
    );
    expect(said).toEqual(["draft 1 rejected: Something is wrong"]);
    expect(() =>
      rejectDrafts(
        repo,
        [1],
        "",
        io(async () => true),
      ),
    ).toThrow("was rejected");
    const list = draftList(repo, true);
    expect(list.drafts.map((d) => [d.id, d.status, d.rejectedNote])).toEqual([[1, "rejected", "by design"]]);
    expect(list.rate).toEqual({ opened: 0, rejected: 1, byLens: { bugs: { opened: 0, rejected: 1 } } });
    expect(draftList(repo).drafts).toEqual([]);
    expect(list.run).toBeNull();
  });
});
