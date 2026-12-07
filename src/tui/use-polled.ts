import { useCallback, useEffect, useRef, useState } from "react";

export type UsePolledReturnType<T> = {
  data: T[];
  /** True only until the first load lands; background reloads keep showing the last data. */
  loading: boolean;
  /** The last load's error. The previous data stays on screen. */
  error: string | null;
  /** A load is running right now (first or background). */
  refreshing: boolean;
  /** When the last successful load landed (ms), or null before the first. */
  updatedAt: number | null;
  refresh: () => void;
};

/** A list loaded now, reloaded every `intervalMs` and on `refresh()`, without blanking in between. */
export const usePolled = <T>(load: () => Promise<T[]>, intervalMs: number): UsePolledReturnType<T> => {
  const [data, setData] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const run = (): void => {
      if (inFlight.current) return;
      inFlight.current = true;
      setRefreshing(true);
      load()
        .then((list) => {
          if (cancelled) return;
          setData(list);
          setError(null);
          setUpdatedAt(Date.now());
        })
        .catch((e: unknown) => {
          if (!cancelled) setError(e instanceof Error ? e.message : String(e));
        })
        .finally(() => {
          inFlight.current = false;
          if (!cancelled) {
            setLoading(false);
            setRefreshing(false);
          }
        });
    };
    run();
    const timer = setInterval(run, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [load, intervalMs, tick]);

  const refresh = useCallback(() => setTick((t) => t + 1), []);
  return { data, loading, error, refreshing, updatedAt, refresh };
};
