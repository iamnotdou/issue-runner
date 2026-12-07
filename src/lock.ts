// One process at a time runs the automation (verifier hand-off, the waiting
// queue). The dashboard, `issues watch` and the MCP server may all be open;
// whichever claims <home>/automation.lock first moves issues on, the others
// only read. When the owner exits or dies, the next one to tick takes over.
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RepoContext } from "./repo";

export type LockOwner = {
  pid: number;
  startedAt: string;
  /** Rewritten by the owner as it ticks. Missing in locks written by older versions. */
  beatAt?: string;
};

/** The owner rewrites its heartbeat at most this often. */
export const BEAT_EVERY_MS = 10_000;
/**
 * A lock whose heartbeat is older than this is free, even when its pid is
 * alive: after a restart the pid may belong to another program, and a hung
 * owner moves nothing on. Well above the longest tick (a fetch, a worktree).
 */
export const STALE_AFTER_MS = 3 * 60_000;

const write = (file: string, owner: LockOwner, flag?: "wx"): void =>
  writeFileSync(file, `${JSON.stringify(owner)}\n`, flag ? { flag } : undefined);

const isStale = (owner: LockOwner, now: number): boolean =>
  owner.beatAt !== undefined && now - Date.parse(owner.beatAt) > STALE_AFTER_MS;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: unknown) {
    // EPERM: it exists, it's just not ours to signal.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

export const readLock = (file: string): LockOwner | null => {
  try {
    const owner = JSON.parse(readFileSync(file, "utf8")) as LockOwner;
    return Number.isInteger(owner.pid) ? owner : null;
  } catch {
    return null;
  }
};

/**
 * Removes the lock file that was judged free (`judged`: a dead or stale owner,
 * or null for garbage). Moves it aside first and looks again: if another
 * claimer replaced it in between, theirs is put back and this returns false.
 */
const removeJudged = (file: string, judged: LockOwner | null, pid: number): boolean => {
  const aside = `${file}.${pid}.old`;
  try {
    renameSync(file, aside);
  } catch {
    return true; // nothing there (any more): the exclusive create decides
  }
  const got = readLock(aside);
  const same = got?.pid === judged?.pid && got?.beatAt === judged?.beatAt;
  if (!same) {
    try {
      linkSync(aside, file);
    } catch {
      // a third claimer already made a new one
    }
  }
  rmSync(aside, { force: true });
  return same;
};

/**
 * Claims the lock for `pid` unless a live process with a fresh heartbeat holds
 * it. Returns whether `pid` holds it now; the owner's call also renews the
 * heartbeat. Creating is exclusive (`wx`), so two claimers of a free lock
 * can't both win.
 */
export const claimLock = (
  file: string,
  pid: number = process.pid,
  alive: (pid: number) => boolean = isAlive,
  now: number = Date.now(),
): boolean => {
  const owner = readLock(file);
  const at = new Date(now).toISOString();
  // Our own lock with a stale heartbeat (the computer slept) is not ours any more:
  // somebody may be taking it over right now, so claim it again like anyone else.
  if (owner?.pid === pid && !isStale(owner, now)) {
    if (!owner.beatAt || now - Date.parse(owner.beatAt) >= BEAT_EVERY_MS) {
      try {
        write(file, { ...owner, beatAt: at });
      } catch {
        // Still ours; the next tick writes it.
      }
    }
    return true;
  }
  if (owner && owner.pid !== pid && alive(owner.pid) && !isStale(owner, now)) return false;
  if (!removeJudged(file, owner, pid)) return false;
  try {
    mkdirSync(dirname(file), { recursive: true });
    write(file, { pid, startedAt: at, beatAt: at }, "wx");
  } catch {
    return readLock(file)?.pid === pid;
  }
  if (pid === process.pid) process.once("exit", () => releaseLock(file, pid));
  return true;
};

/** Gives the lock up, if `pid` holds it. */
export const releaseLock = (file: string, pid: number = process.pid): void => {
  if (readLock(file)?.pid === pid) rmSync(file, { force: true });
};

export const automationLockFile = (repo: RepoContext): string => join(repo.home, "automation.lock");

/** Whether this process runs the automation for the repo (claiming it when it's free). */
export const holdsAutomation = (repo: RepoContext): boolean => claimLock(automationLockFile(repo));

/** Who runs the automation right now, if anyone alive does. */
export const automationOwner = (repo: RepoContext): LockOwner | null => {
  const owner = readLock(automationLockFile(repo));
  return owner && isAlive(owner.pid) && !isStale(owner, Date.now()) ? owner : null;
};
