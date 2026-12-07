import { describe, expect, test } from "bun:test";
import { markdownLines, wrap } from "../src/tui/markdown-lines";
import { fitLines } from "../src/tui/scroll-pane";

describe("wrap", () => {
  test("wraps on words", () => {
    expect(wrap("one two three four", 9)).toEqual(["one two", "three", "four"]);
  });
  test("hard-breaks a word longer than the line", () => {
    expect(wrap("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
  });
});

describe("markdownLines", () => {
  const kinds = (md: string, width = 40): string[] => markdownLines(md, width).map((l) => `${l.kind}:${l.text}`);

  test("headings, bullets and checkboxes", () => {
    expect(kinds("## Steps\n- [x] done\n- [ ] todo\n1. first")).toEqual([
      "heading:Steps",
      "text:• ☑ done",
      "text:• ☐ todo",
      "text:1. first",
    ]);
  });

  test("code blocks keep their lines and drop the fences", () => {
    expect(kinds("```ts\nconst a = 1;\n```")).toEqual(["code:const a = 1;"]);
  });

  test("links keep their text, comments and table rules disappear", () => {
    expect(kinds("<!-- hidden -->see [the docs](https://x.y)\n| a | b |\n|---|---|")).toEqual([
      "text:see the docs",
      "code:| a | b |",
    ]);
  });

  test("collapses runs of blank lines", () => {
    expect(kinds("a\n\n\n\nb")).toEqual(["text:a", "blank:", "text:b"]);
  });
});

describe("fitLines", () => {
  test("pads a short title to the slot", () => expect(fitLines("Fix the bug", 20, 3)).toEqual(["Fix the bug", "", ""]));
  test("cuts a long title with an ellipsis on the last row", () => {
    const lines = fitLines("one two three four five six seven eight nine ten", 10, 2);
    expect(lines).toHaveLength(2);
    expect(lines[1]?.endsWith("…")).toBe(true);
    expect(lines[1]?.length).toBeLessThanOrEqual(10);
  });
});
