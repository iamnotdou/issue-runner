// What an issue has used: one entry per session that worked on it, and the sum.
import type { RepoContext } from "./repo";
import type { SessionRecord, TrackedIssue } from "./state";
import type { Cost } from "./usage";
import { addCosts, costOf, sessionUsage } from "./usage";

export type StepCost = { role: SessionRecord["role"]; round: number; sessionId: string; cost: Cost };
export type IssueCost = { total: Cost; steps: StepCost[] };

/**
 * The issue's sessions, oldest first. Issues tracked before sessions were
 * recorded only know their last fixer and verifier: those are added when the
 * record lacks them, so a fixer started back then still counts.
 */
export const issueSessions = (issue: TrackedIssue): SessionRecord[] => {
  const known = new Set(issue.sessions.map((s) => s.id));
  const at = issue.updatedAt;
  const older: SessionRecord[] = [];
  if (issue.fixerSessionId && !known.has(issue.fixerSessionId)) {
    older.push({ id: issue.fixerSessionId, role: "fixer", round: 1, startedAt: at });
  }
  if (issue.verifierSessionId && !known.has(issue.verifierSessionId)) {
    older.push({ id: issue.verifierSessionId, role: "verifier", round: Math.max(1, issue.round), startedAt: at });
  }
  return [...older, ...issue.sessions];
};

/** A fixer is one session across its rounds, so it is one step; each verifier is its own. */
export const issueCost = (repo: RepoContext, issue: TrackedIssue): IssueCost => {
  const steps = issueSessions(issue).flatMap((s): StepCost[] => {
    const usage = sessionUsage(s.id);
    return usage ? [{ role: s.role, round: s.round, sessionId: s.id, cost: costOf(usage, repo.config.prices) }] : [];
  });
  return { total: addCosts(steps.map((s) => s.cost)), steps };
};

/**
 * What the issue may use before it parks: config `maxCost`, or more once a
 * release raised it. No `maxCost`, no limit, whatever was raised before.
 */
export const budgetOf = (repo: RepoContext, issue: TrackedIssue): number | null => {
  const max = repo.config.maxCost;
  if (max === undefined) return null;
  return Math.max(max, issue.budget ?? 0);
};
