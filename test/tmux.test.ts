import { describe, expect, test } from "bun:test";
import { parseCapture } from "../src/tmux";

describe("parseCapture", () => {
  test("reads the size line, then the screen", () => {
    expect(parseCapture("@@ir-size@@80x3 1\n\x1b[1mhi\x1b[0m\n\nbye")).toEqual({
      width: 80,
      height: 3,
      clients: 1,
      lines: ["\x1b[1mhi\x1b[0m", "", "bye"],
    });
  });

  test("an empty screen is no lines", () => {
    expect(parseCapture("@@ir-size@@80x24 0")).toEqual({ width: 80, height: 24, clients: 0, lines: [] });
  });

  test("anything else is not a capture", () => {
    expect(parseCapture("can't find window")).toBeNull();
  });
});
