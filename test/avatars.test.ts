import { describe, expect, test } from "bun:test";
import stringWidth from "string-width";
import { initialsOf, placeholderRow, tmuxWrap, uploadCommands } from "../src/tui/avatars";

const ESC = "\x1b";

describe("placeholderRow", () => {
  test("one cell per column, each 1 wide to Ink's width library", () => {
    expect(stringWidth(placeholderRow(0, 2))).toBe(2);
    expect(stringWidth(placeholderRow(1, 4))).toBe(4);
  });

  test("cells carry their row and column as diacritics", () => {
    expect([...placeholderRow(1, 2)].map((c) => c.codePointAt(0)?.toString(16))).toEqual([
      "10eeee",
      "30d",
      "305",
      "10eeee",
      "30d",
      "30d",
    ]);
  });
});

describe("uploadCommands", () => {
  test("a virtual placement of the asked size, split into 4096-byte chunks", () => {
    const cmds = uploadCommands(7, "A".repeat(5000), 4, 2);
    expect(cmds).toHaveLength(2);
    expect(cmds[0]).toStartWith(`${ESC}_Ga=T,U=1,f=100,t=d,i=7,c=4,r=2,q=2,m=1;`);
    expect(cmds[1]).toStartWith(`${ESC}_Gm=0;`);
  });
});

test("tmuxWrap doubles every ESC inside the passthrough", () => {
  expect(tmuxWrap(`${ESC}_Gx${ESC}\\`)).toBe(`${ESC}Ptmux;${ESC}${ESC}_Gx${ESC}${ESC}\\${ESC}\\`);
});

test("initials are stable per login", () => {
  expect(initialsOf("alice").text).toBe("AL");
  expect(initialsOf("x").text).toBe("X ");
  expect(initialsOf("alice").color).toBe(initialsOf("alice").color);
});
