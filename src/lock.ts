// One process at a time runs the automation (verifier hand-off, the waiting
// queue). The dashboard, `issues watch` and the MCP server may all be open;
// whichever claims <home>/automation.lock first moves issues on, the others
// only read. When the owner exits or dies, the next one to tick takes over.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RepoContext } from "./repo";

export type LockOwner = { pid: number; startedAt: string };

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
 * Claims the lock for `pid` unless a live process holds it. Returns whether
 * `pid` holds it now. Creating is exclusive (`wx`), so two claimers of a free
 * lock can't both win.
 */
export const claimLock = (
  file: string,
  pid: number = process.pid,
  alive: (pid: number) => boolean = isAlive,
): boolean => {
  const owner = readLock(file);
  if (owner?.pid === pid) return true;
  if (owner && alive(owner.pid)) return false;
  if (existsSync(file)) rmSync(file, { force: true });
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ pid, startedAt: new Date().toISOString() })}\n`, { flag: "wx" });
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
  return owner && isAlive(owner.pid) ? owner : null;
};
