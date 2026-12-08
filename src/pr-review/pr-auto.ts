// The loop after a PR opens, without a keypress: with config `autoSendBack`,
// a PR's problems (failing CI, AI review findings, conflicts) go back to its
// fixer; with `autoPush`, the verified result is pushed to the same PR. Both
// are off unless the user turns them on: pushing acts on GitHub. Runs with
// the PR refresh, in the process that holds the automation lock.
import { DEFAULT_MAX_ROUNDS } from "../config";
import { logEvent } from "../events";
import { unpushedCount } from "../git";
import { fetchPullRequest } from "../github";
import { hasFreeSlot } from "../launch";
import { pushToPullRequest } from "../lifecycle";
import type { RepoContext } from "../repo";
import { autoPushDue, autoSendBackCandidate, autoSendBackDecision } from "../rules";
import { readState, updateIssue } from "../state";
import { describeReasons, feedbackInputs, feedbackReasons, sendPrBack } from "./pr-feedback";

/** A follow-up that failed is not tried again for this long: a rejected push or no network stays rejected for a while. */
const RETRY_FAILED_AFTER_MS = 10 * 60_000;
const failed = new Map<string, { at: number; message: string }>();

export const autoPrLoop = async (repo: RepoContext): Promise<void> => {
  const { autoSendBack, autoPush } = repo.config;
  if (!autoSendBack && !autoPush) return;
  const maxRounds = repo.config.maxRounds ?? DEFAULT_MAX_ROUNDS;
  for (const issue of Object.values(readState(repo).issues)) {
    if (issue.pr?.state !== "OPEN" || issue.settledAt) continue;
    const key = `${repo.slug}#${issue.number}`;
    const last = failed.get(key);
    if (last && Date.now() - last.at < RETRY_FAILED_AFTER_MS) continue;
    try {
      const ahead = await unpushedCount(repo, issue.branch);
      if (autoPush && autoPushDue(issue, ahead)) {
        await pushToPullRequest(repo, issue.number);
        failed.delete(key);
        continue; // CI starts over on the new head: look again next time
      }
      if (!autoSendBack) continue;
      // No `gh` call for an issue that could not be sent back anyway.
      if (!autoSendBackCandidate(issue, ahead)) continue;
      const pr = await fetchPullRequest(repo, issue.pr.number);
      failed.delete(key);
      const inputs = feedbackInputs(repo, pr);
      // A refused merge is not counted here: the refusal is not tied to a head, and a fixer cannot fix branch protection.
      const reasons = feedbackReasons(inputs).filter((r) => r !== "merge");
      const decision = autoSendBackDecision(issue, pr.headRefOid, reasons, ahead, maxRounds);
      if (decision === "send") {
        // Within `maxSessions`, like any start: the rest wait for a later refresh.
        if (!hasFreeSlot(repo)) continue;
        await sendPrBack(repo, issue, inputs);
        updateIssue(repo, issue.number, { prRounds: issue.prRounds + 1, sentBackFor: pr.headRefOid });
      } else if (decision === "park") {
        const text = `PR #${pr.number} was sent back ${issue.prRounds} time${issue.prRounds === 1 ? "" : "s"} and still has: ${describeReasons(reasons)}`;
        updateIssue(repo, issue.number, {
          note: `${text} — release it to try again`,
          parked: { code: "pr-rounds", at: new Date().toISOString() },
        });
        logEvent(repo, { kind: "problem", issue: issue.number, pr: pr.number, text });
      }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      // Said once per problem, not on every refresh.
      if (last?.message !== message) {
        logEvent(repo, {
          kind: "problem",
          issue: issue.number,
          pr: issue.pr.number,
          text: `automatic PR follow-up failed, trying again in ${RETRY_FAILED_AFTER_MS / 60_000} minutes: ${message}`,
        });
      }
      failed.set(key, { at: Date.now(), message });
    }
  }
};
