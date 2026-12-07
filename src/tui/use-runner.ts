import { useCallback, useEffect, useRef, useState } from "react";
import type { DiffStat } from "../git";
import { diffStat } from "../git";
import type { SessionsSnapshot } from "../launch";
import { syncSessions } from "../launch";
import { refreshPullRequests } from "../lifecycle";
import type { RepoContext } from "../repo";
import type { RunnerState } from "../state";
import { readState } from "../state";

const SYNC_MS = 2000;
const STATS_MS = 5000;
const PR_MS = 30_000;

export type UseRunnerReturnType = {
  state: RunnerState;
  sessions: SessionsSnapshot;
  stats: Record<string, DiffStat | null>;
  /** Re-read state now (after an action). */
  reload: () => void;
  refreshPrs: () => Promise<void>;
};

/**
 * The dashboard's heartbeat: session sync + automation every 2 s, diff stats
 * every 5 s, PR state from GitHub every 30 s.
 */
export const useRunner = (repo: RepoContext): UseRunnerReturnType => {
  const [state, setState] = useState<RunnerState>(() => readState(repo));
  const [sessions, setSessions] = useState<SessionsSnapshot>({});
  const [stats, setStats] = useState<Record<string, DiffStat | null>>({});
  const alive = useRef(true);

  const reload = useCallback(() => setState(readState(repo)), [repo]);

  const refreshPrs = useCallback(async () => {
    await refreshPullRequests(repo).catch(() => {});
    if (alive.current) setState(readState(repo));
  }, [repo]);

  useEffect(() => {
    alive.current = true;
    const sync = (): void => {
      syncSessions(repo)
        .then((snapshot) => {
          if (!alive.current) return;
          setSessions(snapshot);
          setState(readState(repo));
        })
        .catch(() => {});
    };
    const loadStats = async (): Promise<void> => {
      const issues = Object.values(readState(repo).issues).filter((i) => !i.settledAt);
      const entries = await Promise.all(
        issues.map(async (i) => [String(i.number), await diffStat(repo, i.branch).catch(() => null)] as const),
      );
      if (alive.current) setStats(Object.fromEntries(entries));
    };
    sync();
    void loadStats();
    void refreshPrs();
    const timers = [
      setInterval(sync, SYNC_MS),
      setInterval(() => void loadStats(), STATS_MS),
      setInterval(() => void refreshPrs(), PR_MS),
    ];
    return () => {
      alive.current = false;
      for (const t of timers) clearInterval(t);
    };
  }, [repo, refreshPrs]);

  return { state, sessions, stats, reload, refreshPrs };
};
