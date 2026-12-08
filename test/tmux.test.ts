import { describe, expect, test } from "bun:test";
import { parseCapture, verifierWindowName, windowName, windowTarget } from "../src/tmux";

describe("windowTarget", () => {
  test("names the session and the window exactly, so issue 1 never means issue 12", () => {
    expect(windowTarget("ir-o-r", windowName(1))).toBe("=ir-o-r:=issue-1");
    expect(windowTarget("ir-o-r", verifierWindowName(12))).toBe("=ir-o-r:=verify-12");
  });
});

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
