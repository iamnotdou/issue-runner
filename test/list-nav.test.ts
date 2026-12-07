import { describe, expect, test } from "bun:test";
import type { ListNavState } from "../src/tui/use-list-nav";
import { reducer } from "../src/tui/use-list-nav";

const at = (cursor: number, offset = 0, selected: number[] = []): ListNavState => ({
  cursor,
  offset,
  selected: new Set(selected),
});

describe("list navigation", () => {
  test("moving past the bottom of the view scrolls it", () => {
    const s = reducer(at(4, 0), { type: "move", to: "down", count: 20, height: 5 });
    expect(s).toMatchObject({ cursor: 5, offset: 1 });
  });

  test("moves clamp to the list", () => {
    expect(reducer(at(0), { type: "move", to: "up", count: 3, height: 5 }).cursor).toBe(0);
    expect(reducer(at(2), { type: "move", to: "end", count: 3, height: 5 }).cursor).toBe(2);
  });

  test("scrolling moves the view, never the hovered row", () => {
    const s = reducer(at(2, 0), { type: "scroll", delta: 9, count: 30, height: 5 });
    expect(s).toMatchObject({ cursor: 2, offset: 9 });
  });

  test("scrolling stops at either end", () => {
    expect(reducer(at(0, 0), { type: "scroll", delta: -3, count: 30, height: 5 }).offset).toBe(0);
    expect(reducer(at(0, 20), { type: "scroll", delta: 30, count: 30, height: 5 }).offset).toBe(25);
  });

  test("a move after scrolling brings the view back to the cursor", () => {
    const scrolled = reducer(at(2, 0), { type: "scroll", delta: 12, count: 30, height: 5 });
    const s = reducer(scrolled, { type: "move", to: "down", count: 30, height: 5 });
    expect(s).toMatchObject({ cursor: 3, offset: 3 });
  });

  test("space toggles the hovered id and moves on", () => {
    const s = reducer(at(1), { type: "toggleCurrent", ids: [10, 11, 12], height: 5 });
    expect([...s.selected]).toEqual([11]);
    expect(s.cursor).toBe(2);
  });

  test("select-all toggles every visible id, then clears them", () => {
    const on = reducer(at(0, 0, [10]), { type: "toggleAll", ids: [10, 11] });
    expect([...on.selected].sort()).toEqual([10, 11]);
    expect(reducer(on, { type: "toggleAll", ids: [10, 11] }).selected.size).toBe(0);
  });
});
