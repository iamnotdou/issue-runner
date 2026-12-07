import { useCallback, useEffect, useState } from "react";
import type { RepoContext } from "../repo";
import type { Explanation } from "./explain";
import { generateExplanation, readExplanation, workFingerprint } from "./explain";

// Module-level so a generation keeps going (and lands in the cache) after the overlay closes.
const inFlight = new Map<number, Promise<unknown>>();
const failures = new Map<number, string>();

export type UseExplanationReturnType = {
  explanation: Explanation | null;
  /** The work changed since it was written (r writes it again). */
  stale: boolean;
  generating: boolean;
  error: string | null;
  regenerate: () => void;
};

/** The cached explanation of `number`, generating it the first time it is asked for. */
export const useExplanation = (repo: RepoContext, number: number | null): UseExplanationReturnType => {
  const [, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const start = useCallback(
    (n: number): void => {
      if (inFlight.has(n)) return;
      failures.delete(n);
      const job = generateExplanation(repo, n)
        .catch((e: unknown) => {
          failures.set(n, e instanceof Error ? e.message : String(e));
        })
        .finally(() => {
          inFlight.delete(n);
          bump();
        });
      inFlight.set(n, job);
      bump();
    },
    [repo, bump],
  );

  useEffect(() => {
    if (number === null) return;
    const running = inFlight.get(number);
    if (running) {
      // Opened again while it is still being written: redraw when it lands.
      let alive = true;
      void running.finally(() => alive && bump());
      return () => {
        alive = false;
      };
    }
    if (!readExplanation(repo, number) && !failures.has(number)) start(number);
  }, [repo, number, start, bump]);

  if (number === null) return { explanation: null, stale: false, generating: false, error: null, regenerate: () => {} };
  const explanation = readExplanation(repo, number);
  return {
    explanation,
    stale: explanation !== null && explanation.fingerprint !== workFingerprint(repo, number),
    generating: inFlight.has(number),
    error: failures.get(number) ?? null,
    regenerate: () => start(number),
  };
};
