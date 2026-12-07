import { statSync } from "node:fs";
import { join } from "node:path";
import { useCallback, useRef } from "react";
import type { ActivityEvent } from "../events";
import { readEvents } from "../events";
import type { RepoContext } from "../repo";
import type { UsePolledReturnType } from "./use-polled";
import { usePolled } from "./use-polled";

const ACTIVITY_MS = 3_000;

/** The activity log, newest first; re-read every 3 s, parsed only when the file changed. */
export const useActivity = (repo: RepoContext): UsePolledReturnType<ActivityEvent> => {
  const cache = useRef<{ stamp: string; events: ActivityEvent[] } | null>(null);
  const load = useCallback(async (): Promise<ActivityEvent[]> => {
    let stamp = "";
    try {
      const st = statSync(join(repo.home, "events.jsonl"));
      stamp = `${st.mtimeMs}:${st.size}`;
    } catch {
      stamp = "none";
    }
    if (cache.current?.stamp === stamp) return cache.current.events;
    const events = readEvents(repo);
    cache.current = { stamp, events };
    return events;
  }, [repo]);
  return usePolled(load, ACTIVITY_MS);
};
