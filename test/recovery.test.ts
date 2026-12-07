import { describe, expect, test } from "bun:test";
import { lostSession, lostTracker, type SessionSigns } from "../src/recovery";

const gone: SessionSigns = { window: false, ended: false, signal: false };
const live: SessionSigns = { window: true, ended: false, signal: false };

describe("lostSession", () => {
  test("a fixing issue with no window, no ended marker and no status line lost its fixer", () => {
    expect(lostSession("fixing", false, gone, gone)).toBe("fixer");
  });

  test("a verifying issue whose verifier is gone lost its verifier, even when the fixer window is gone too", () => {
    expect(lostSession("verifying", false, gone, gone)).toBe("verifier");
  });

  test("not lost: a live window, a session that ended on its own, or a line already written", () => {
    expect(lostSession("fixing", false, live, gone)).toBeNull();
    expect(lostSession("fixing", false, { ...gone, ended: true }, gone)).toBeNull();
    expect(lostSession("fixing", false, { ...gone, signal: true }, gone)).toBeNull();
    expect(lostSession("verifying", false, gone, { ...gone, signal: true })).toBeNull();
  });

  test("only fixing and verifying wait on a session; settled issues never do", () => {
    for (const status of ["queued", "fixed", "verified", "failed", "blocked"]) {
      expect(lostSession(status, false, gone, gone)).toBeNull();
    }
    expect(lostSession("fixing", true, gone, gone)).toBeNull();
  });
});

describe("lostTracker", () => {
  test("confirms only on the second lost tick in a row", () => {
    const t = lostTracker();
    expect(t.confirm("a", true)).toBe(false);
    expect(t.confirm("a", true)).toBe(true);
  });

  test("one tick seeing the window resets it", () => {
    const t = lostTracker();
    t.confirm("a", true);
    t.confirm("a", false);
    expect(t.confirm("a", true)).toBe(false);
  });

  test("remembers a recovery until the session is seen running again", () => {
    const t = lostTracker();
    t.confirm("a", true);
    t.confirm("a", true);
    t.markTried("a");
    expect(t.confirm("a", true)).toBe(false);
    expect(t.confirm("a", true)).toBe(true);
    expect(t.tried("a")).toBe(true);
    t.confirm("a", false);
    expect(t.tried("a")).toBe(false);
  });
});
