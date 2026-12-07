// Sessions lost to a restart. When the computer shuts down or tmux stops,
// every window goes, but the files stay: an issue still says `fixing` or
// `verifying` and waits for a line that no session will write. A session
// counts as lost when its step is in progress and there is no window, no
// `ended` marker and no status/verdict line. The tick (src/launch.ts) then
// resumes the fixer or starts a fresh verifier.

export type LostRole = "fixer" | "verifier";

/** What the files and tmux say about one session. */
export type SessionSigns = {
  window: boolean;
  /** The launch script touched its `ended` marker: Claude exited on its own. */
  ended: boolean;
  /** Its status (fixer) or verdict (verifier) line is written. */
  signal: boolean;
};

const gone = (s: SessionSigns): boolean => !s.window && !s.ended && !s.signal;

/** The session the issue is waiting on, when it is gone; null when nothing is lost. */
export const lostSession = (
  status: string,
  settled: boolean,
  fixer: SessionSigns,
  verifier: SessionSigns,
): LostRole | null => {
  if (settled) return null;
  if (status === "fixing" && gone(fixer)) return "fixer";
  if (status === "verifying" && gone(verifier)) return "verifier";
  return null;
};

/**
 * Debounces and limits recovery. A session must look lost on two ticks in a
 * row (one look can miss a window that is just opening, or a busy tmux), and
 * is recovered once: if it is lost again before it was seen running, the
 * caller gives up instead of looping.
 */
export const lostTracker = () => {
  const seen = new Set<string>();
  const tried = new Set<string>();
  return {
    /** Call every tick for every session; true when `key` is lost for the second tick running. */
    confirm(key: string, lost: boolean): boolean {
      if (!lost) {
        seen.delete(key);
        tried.delete(key);
        return false;
      }
      if (seen.has(key)) return true;
      seen.add(key);
      return false;
    },
    tried: (key: string): boolean => tried.has(key),
    markTried(key: string): void {
      tried.add(key);
      seen.delete(key);
    },
    forget(key: string): void {
      seen.delete(key);
      tried.delete(key);
    },
  };
};
