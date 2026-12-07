import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BEAT_EVERY_MS, claimLock, readLock, releaseLock, STALE_AFTER_MS } from "../src/lock";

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

  test("the owner renews its heartbeat; a live pid with a stale one loses the lock", () => {
    const f = lockFile();
    const t0 = Date.parse("2026-01-01T00:00:00Z");
    claimLock(f, 111, () => true, t0);
    const first = readLock(f)?.beatAt;
    claimLock(f, 111, () => true, t0 + BEAT_EVERY_MS - 1);
    expect(readLock(f)?.beatAt).toBe(first);
    claimLock(f, 111, () => true, t0 + BEAT_EVERY_MS);
    expect(readLock(f)?.beatAt).not.toBe(first);
    expect(claimLock(f, 222, () => true, t0 + BEAT_EVERY_MS + STALE_AFTER_MS)).toBe(false);
    expect(claimLock(f, 222, () => true, t0 + BEAT_EVERY_MS + STALE_AFTER_MS + 1)).toBe(true);
    expect(readLock(f)?.pid).toBe(222);
    // The old owner wakes up: it sees a fresh lock that isn't its own and stands down.
    expect(claimLock(f, 111, () => true, t0 + BEAT_EVERY_MS + STALE_AFTER_MS + 2)).toBe(false);
  });

  test("an owner whose own heartbeat went stale claims again instead of renewing over a taker", () => {
    const f = lockFile();
    const t0 = Date.parse("2026-01-01T00:00:00Z");
    claimLock(f, 111, () => true, t0);
    const woke = t0 + STALE_AFTER_MS + 1;
    // Nobody took it while it slept: it gets it back, with a fresh start.
    expect(claimLock(f, 111, () => true, woke)).toBe(true);
    expect(readLock(f)?.startedAt).toBe(new Date(woke).toISOString());
    // Somebody did: the taker keeps it.
    expect(claimLock(f, 222, () => true, woke + STALE_AFTER_MS + 1)).toBe(true);
    expect(claimLock(f, 111, () => true, woke + STALE_AFTER_MS + 2)).toBe(false);
    expect(readLock(f)?.pid).toBe(222);
  });

  test("a lock without a heartbeat (older version) is held for as long as its pid lives", () => {
    const f = lockFile();
    writeFileSync(f, JSON.stringify({ pid: 111, startedAt: "2020-01-01T00:00:00Z" }));
    expect(claimLock(f, 222, () => true)).toBe(false);
    expect(claimLock(f, 222, () => false)).toBe(true);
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
