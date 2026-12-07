import { describe, expect, test } from "bun:test";
import { matchIssue, searchIssues } from "../src/tui/search";

const issue = (number: number, title: string, extra: { body?: string; labels?: string[]; author?: string } = {}) => ({
  number,
  title,
  body: extra.body ?? "",
  author: { login: extra.author ?? "someone" },
  labels: (extra.labels ?? []).map((name) => ({ name })),
});

describe("searchIssues", () => {
  const issues = [
    issue(1, "Daemon reconnect loses tokens"),
    issue(2, "Sidebar reconnecting spinner", { labels: ["ui"] }),
    issue(3, "Billing page crash", { body: "the daemon logs show a reconnect storm" }),
    issue(912, "Vault unlock on Safari", { labels: ["vault", "bug"] }),
  ];

  test("every word must match, in any field", () => {
    expect(searchIssues(issues, "vault bug").map((r) => r.issue.number)).toEqual([912]);
    expect(searchIssues(issues, "vault nothing")).toEqual([]);
  });

  test("whole words rank above prefixes, title above the description", () => {
    expect(searchIssues(issues, "reconnect").map((r) => r.issue.number)).toEqual([1, 2, 3]);
  });

  test("number and #number", () => {
    expect(searchIssues(issues, "#912")[0]?.issue.number).toBe(912);
    expect(searchIssues(issues, "91")[0]?.issue.number).toBe(912);
  });

  test("fuzzy: letters in order from a word start", () => {
    expect(searchIssues(issues, "rcnct").map((r) => r.issue.number)).toEqual([1, 2]);
  });

  test("case, accents and Turkish ı don't matter", () => {
    expect(searchIssues([issue(5, "Şifre sıfırlama çalışmıyor")], "sifre calismiyor")).toHaveLength(1);
    expect(searchIssues([issue(6, "İNDİR butonu")], "indir")).toHaveLength(1);
  });

  test("empty query keeps the order", () => {
    expect(searchIssues(issues, "  ").map((r) => r.issue.number)).toEqual([1, 2, 3, 912]);
  });
});

describe("matchIssue ranges", () => {
  test("title and label ranges to highlight, every occurrence", () => {
    const m = matchIssue(issue(7, "Fix the fix", { labels: ["fixes"] }), "fix");
    expect(m?.title).toEqual([
      { start: 0, end: 3 },
      { start: 8, end: 11 },
    ]);
    expect(m?.labels.fixes).toEqual([{ start: 0, end: 3 }]);
    expect(m?.inBody).toBe(false);
  });
  test("a description-only hit is flagged", () => {
    expect(matchIssue(issue(8, "Title", { body: "storm" }), "storm")?.inBody).toBe(true);
  });
});
