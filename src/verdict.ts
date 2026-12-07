// The verifier's one line (docs/session-protocol.md), and what happens when it
// never comes: a verifier that ended without `PASS` or `FAIL` would otherwise
// leave its issue `verifying` for good.

export type Verdict = { kind: "pass" } | { kind: "fail"; reason: string };

/** A line starting `PASS` or `FAIL` (`PASSED`, `FAILED: <reason>` too); null for anything else, an empty file included. */
export const parseVerdict = (line: string): Verdict | null => {
  const text = line.trim();
  if (/^PASS/i.test(text)) return { kind: "pass" };
  if (/^FAIL/i.test(text))
    return { kind: "fail", reason: text.replace(/^FAIL(ED|URE)?:?\s*/i, "") || "verifier found problems" };
  return null;
};

// Long enough that a fixer's own `BLOCKED: <reason>` won't start with it.
const NO_VERDICT = "no verdict: the verifier ended";

/** The note of an issue whose verifier ended without a verdict; `line` is what it wrote instead, if anything. */
export const noVerdictNote = (line: string): string => {
  const wrote = line.trim().split("\n")[0]?.slice(0, 80);
  return wrote
    ? `${NO_VERDICT} after writing "${wrote}" — verify again`
    : `${NO_VERDICT} without writing one — verify again`;
};

/** A blocked issue that is waiting for a new verification, not for an answer to its fixer. */
export const isNoVerdict = (issue: { status: string; note: string | null }): boolean =>
  issue.status === "blocked" && (issue.note ?? "").startsWith(NO_VERDICT);
