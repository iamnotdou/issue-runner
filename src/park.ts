// Parked issues: every way an issue stops on a failure, in one place. The
// automation never starts a session for a parked issue (`retryBlocker`,
// src/rules.ts); it moves again when you release it (`releaseIssue`,
// src/launch.ts) or act on it yourself.
import type { ParkCode, TrackedIssue } from "./state";

export const PARK_LABEL: Record<ParkCode, string> = {
  rounds: "out of rounds",
  "no-verdict": "no verdict",
  "session-lost": "session lost",
  setup: "setup failed",
  "fixer-blocked": "needs an answer",
  cost: "over budget",
  "pr-rounds": "PR sent back too often",
};

/** What releasing does, said before it is done. */
export const RELEASE_DOES: Record<ParkCode, string> = {
  rounds: "sends the verifier's findings to the fixer for one more round",
  "no-verdict": "starts a fresh verifier",
  "session-lost": "starts the lost session again",
  setup: "runs setup again and starts the fixer",
  "fixer-blocked": "nothing: the fixer is waiting for an answer",
  cost: "allows another budget's worth and carries on where it stopped",
  "pr-rounds": "lets the automation send its PR back again",
};

export const parkLabel = (issue: Pick<TrackedIssue, "parked">): string | null =>
  issue.parked ? PARK_LABEL[issue.parked.code] : null;
