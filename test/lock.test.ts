import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimLock, readLock, releaseLock } from "../src/lock";

const lockFile = (): string => join(mkdtempSync(join(tmpdir(), "ir-lock-")), "automation.lock");

describe("automation lock", () => {
  test("the first claimer wins; a live owner keeps it", () => {
    const f = lockFile();
    expect(claimLock(f, 111, () => true)).toBe(true);
    expect(claimLock(f, 222, () => true)).toBe(false);
    expect(claimLock(f, 111, () => true)).toBe(true);
    expect(readLock(f)?.pid).toBe(111);
  });

  test("a dead owner's lock is taken over", () => {
    const f = lockFile();
    claimLock(f, 111, () => true);
    expect(claimLock(f, 222, (pid) => pid !== 111)).toBe(true);
    expect(readLock(f)?.pid).toBe(222);
  });

  test("release only gives up your own lock; garbage counts as free", () => {
    const f = lockFile();
    claimLock(f, 111, () => true);
    releaseLock(f, 222);
    expect(readLock(f)?.pid).toBe(111);
    releaseLock(f, 111);
    expect(readLock(f)).toBeNull();
    writeFileSync(f, "not json");
    expect(claimLock(f, 333, () => true)).toBe(true);
  });
});
