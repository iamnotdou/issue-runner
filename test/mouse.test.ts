import { describe, expect, test } from "bun:test";
import { extractMouse } from "../src/tui/mouse";

describe("extractMouse", () => {
  test("pulls wheel reports out and passes keys through", () => {
    const r = extractMouse("", "j\x1b[<65;120;7Mk\x1b[<64;3;4M");
    expect(r.rest).toBe("jk");
    expect(r.wheel).toEqual([
      { direction: "down", x: 120, y: 7 },
      { direction: "up", x: 3, y: 4 },
    ]);
  });

  test("drops clicks without emitting wheel events", () => {
    const r = extractMouse("", "\x1b[<0;5;5M\x1b[<0;5;5m");
    expect(r).toEqual({ rest: "", carry: "", wheel: [] });
  });

  test("a report split across chunks is carried over", () => {
    const first = extractMouse("", "a\x1b[<65;1");
    expect(first).toMatchObject({ rest: "a", carry: "\x1b[<65;1", wheel: [] });
    const second = extractMouse(first.carry, "0;2M");
    expect(second.wheel).toEqual([{ direction: "down", x: 10, y: 2 }]);
  });

  test("a lone escape (the esc key) is not swallowed", () => {
    expect(extractMouse("", "\x1b").rest).toBe("\x1b");
  });
});
