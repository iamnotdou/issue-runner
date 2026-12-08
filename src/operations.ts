// What the CLI's commands and the MCP server's tools do, once. Each operation
// checks the rules (src/rules.ts) before asking, asks through `io.ask` before
// anything outward-facing, and reports each thing it did through `io.say`.
// A refusal is thrown as `Refused`; front ends decide how to ask and print.

import { acceptRates, draftFile, readDrafts } from "./finder/drafts";
import {
  cancelFind,
  draftToOpen,
  findCost,
  findWindow,
  latestRun,
  openDraft,
  rejectDraft,
  startFind,
} from "./finder/finder";
import { isLens, LENSES } from "./finder/finding";
import { unpushedCount } from "./git";
import { fetchIssue, fetchPullRequest, listOpenPullRequests } from "./github";
import type { ActionResultJson, DraftListJson, PrJson } from "./json";
import { actionResult, draftJson, findRunJson, JSON_VERSION, prJson } from "./json";
import { approvePlan, messageFixer, rejectPlan, releaseIssue, reverify, startIssue } from "./launch";
import {
  discardIssue,
  openPullRequest,
  pushToPullRequest,
  settleIssue,
  unsettleIssue,
  WORKTREE_KEPT,
} from "./lifecycle";
import { automationOwner } from "./lock";
import {
  describeReasons,
  feedbackInputs,
  feedbackReasons,
  sendPrBack,
  trackedIssueForPr,
} from "./pr-review/pr-feedback";
import { mergePullRequest, planMerge } from "./pr-review/pr-merge";
import { cancelPrReview, prReviewSkillInstalled, prReviewState, startPrReview } from "./pr-review/pr-review";
import type { RepoContext } from "./repo";
import { startReview } from "./review/review";
import { enforce, mergeBlocker, openPrBlocker, prReviewBlocker, pushBlocker, Refused, sendBackBlocker } from "./rules";
import { listSkills } from "./skills";
import type { TrackedIssue } from "./state";
import { getIssue, readState, removeIssue, trackIssues } from "./state";
import { windowName } from "./tmux";

export type OperationIo = {
  /** Asked before anything outward-facing or destructive; false skips that one. */
  ask: (question: string) => Promise<boolean>;
  say: (result: ActionResultJson) => void;
  /** A side note that is not a result (an issue that is already closed). */
  warn?: (message: string) => void;
};

type Say = Parameters<typeof actionResult>[0];

const sayer =
  (io: OperationIo) =>
  (r: Say): void =>
    io.say(actionResult(r));

// ── Queries ────────────────────────────────────────────────────────────────

/** Tracked issues, newest first; settled ones only with `all`. */
export const trackedIssues = (repo: RepoContext, all = false): TrackedIssue[] =>
  Object.values(readState(repo).issues)
    .filter((i) => all || !i.settledAt)
    .sort((a, b) => b.number - a.number);

/** Open PRs (with `all`, recently merged too), each with its AI review, merge gate and what send-back would send. */
export const pullRequests = async (repo: RepoContext, all = false): Promise<PrJson[]> =>
  (await listOpenPullRequests(repo))
    .filter((p) => all || p.state === "OPEN")
    .map((p) => {
      const inputs = feedbackInputs(repo, p);
      return prJson({
        pr: p,
        issue: trackedIssueForPr(repo, p)?.number ?? null,
        review: inputs.review,
        mergeBlocked: mergeBlocker(p, inputs.review),
        sendBack: p.state === "OPEN" ? feedbackReasons(inputs) : [],
      });
    });

// ── Issues ─────────────────────────────────────────────────────────────────

export const addIssues = async (repo: RepoContext, numbers: number[], io: OperationIo): Promise<void> => {
  const say = sayer(io);
  const known = readState(repo).issues;
  const fresh = numbers.filter((n) => {
    if (known[String(n)]) say({ issue: n, outcome: "already-tracked", message: `#${n} already tracked` });
    return !known[String(n)];
  });
  const issues = await Promise.all(fresh.map((n) => fetchIssue(repo, n)));
  for (const issue of issues) {
    if (issue.state !== "OPEN") io.warn?.(`#${issue.number} is ${issue.state.toLowerCase()}`);
  }
  for (const n of trackIssues(repo, issues)) {
    say({ issue: n, outcome: "tracked", message: `+ #${n} ${issues.find((i) => i.number === n)?.title ?? ""}` });
  }
};

export const startIssues = async (
  repo: RepoContext,
  numbers: number[],
  skillName: string,
  io: OperationIo,
): Promise<void> => {
  const skills = listSkills(repo);
  const skill = skills.find((s) => s.name === skillName);
  if (!skill) {
    throw new Refused({
      code: "unknown-skill",
      reason: `unknown skill "${skillName}" — one of: ${skills.map((s) => s.name).join(", ")}`,
    });
  }
  for (const n of numbers) {
    const result = await startIssue(repo, n, skill);
    const where =
      result.outcome === "waiting"
        ? "waits for a free slot (the dashboard, `issues watch` or the MCP server starts it)"
        : `tmux ${repo.tmuxSession}:${windowName(n)}`;
    sayer(io)({ issue: n, outcome: result.outcome, message: `#${n} ${result.outcome} (${skill.name}) — ${where}` });
  }
};

export const reverifyIssues = async (repo: RepoContext, numbers: number[], io: OperationIo): Promise<void> => {
  for (const n of numbers) {
    await reverify(repo, n);
    sayer(io)({ issue: n, outcome: "started", message: `#${n} verifier started — issues attach ${n} --verifier` });
  }
};

/** Releases parked issues: each does again what stopped it, once (src/park.ts). */
export const releaseIssues = async (repo: RepoContext, numbers: number[], io: OperationIo): Promise<void> => {
  for (const n of numbers) {
    const did = await releaseIssue(repo, n);
    sayer(io)({ issue: n, outcome: "released", message: `#${n} released — ${did}` });
  }
};

/** Types a message into the issue's fixer session: an answer to a blocked fixer, or more to do. */
export const messageFixers = async (
  repo: RepoContext,
  numbers: number[],
  message: string,
  io: OperationIo,
): Promise<void> => {
  for (const n of numbers) {
    await messageFixer(repo, n, message);
    sayer(io)({ issue: n, outcome: "sent", message: `#${n}: message delivered to its fixer — it is fixing again` });
  }
};

/** Approves finished investigations: each report becomes the plan its fixer starts with. */
export const approvePlans = async (repo: RepoContext, numbers: number[], io: OperationIo): Promise<void> => {
  for (const n of numbers) {
    const r = await approvePlan(repo, n);
    const how = r.outcome === "waiting" ? "the fixer waits for a free slot" : "the fixer started with it";
    sayer(io)({ issue: n, outcome: "approved", message: `#${n}: plan approved — ${how}` });
  }
};

/** Sends a finished investigation back to its session with what is wrong with the plan. */
export const rejectPlans = async (
  repo: RepoContext,
  numbers: number[],
  note: string,
  io: OperationIo,
): Promise<void> => {
  for (const n of numbers) {
    await rejectPlan(repo, n, note);
    sayer(io)({ issue: n, outcome: "rejected", message: `#${n}: plan sent back — it is being looked into again` });
  }
};

export const blindReviewIssues = async (repo: RepoContext, numbers: number[], io: OperationIo): Promise<void> => {
  for (const n of numbers) {
    const r = await startReview(repo, n);
    sayer(io)({
      issue: n,
      pr: r.pr,
      outcome: "started",
      message: `#${n} blind review of PR #${r.pr} started — issues attach ${n} --review`,
    });
  }
};

export const settleIssues = async (
  repo: RepoContext,
  numbers: number[],
  undo: boolean,
  io: OperationIo,
): Promise<void> => {
  const say = sayer(io);
  for (const n of numbers) {
    if (undo) {
      unsettleIssue(repo, n);
      say({ issue: n, outcome: "unsettled", message: `#${n} back in the list` });
    } else {
      const r = await settleIssue(repo, n);
      say({
        issue: n,
        outcome: "settled",
        message: `#${n} settled${r.kept ? `, worktree kept (${WORKTREE_KEPT[r.kept]})` : ", worktree removed"}`,
      });
    }
  }
};

export const discardIssues = async (repo: RepoContext, numbers: number[], io: OperationIo): Promise<void> => {
  const say = sayer(io);
  for (const n of numbers) {
    const issue = getIssue(repo, n);
    if (!(await io.ask(`Discard #${n}? Stops its sessions, deletes ${issue.worktree} and branch ${issue.branch}.`))) {
      say({ issue: n, outcome: "skipped", message: `#${n} kept` });
      continue;
    }
    await discardIssue(repo, n);
    say({
      issue: n,
      outcome: "discarded",
      message: `#${n} discarded (reports kept in ${repo.home}/archive/discarded)`,
    });
  }
};

export const untrackIssues = (repo: RepoContext, numbers: number[], io: OperationIo): void => {
  for (const n of numbers) {
    removeIssue(repo, n);
    sayer(io)({ issue: n, outcome: "removed", message: `- #${n}` });
  }
};

// ── Pull requests ──────────────────────────────────────────────────────────

/** Pushes each issue's branch and opens its PR (draft unless verified). */
export const openPrs = async (repo: RepoContext, numbers: number[], io: OperationIo): Promise<void> => {
  const say = sayer(io);
  for (const n of numbers) {
    const issue = getIssue(repo, n);
    const refusal = openPrBlocker(issue);
    if (refusal) {
      enforce(refusal.code === "merged" ? { ...refusal, reason: `${refusal.reason} — issues settle ${n}` } : refusal);
    }
    if (issue.pr?.state === "OPEN") {
      say({
        issue: n,
        pr: issue.pr.number,
        outcome: "exists",
        message: `#${n} already has PR #${issue.pr.number}: ${issue.pr.url}`,
        url: issue.pr.url,
      });
      continue;
    }
    const kind = issue.status === "verified" ? "a PR" : "a draft PR (not verified)";
    if (!(await io.ask(`Push ${issue.branch} and open ${kind} into ${repo.defaultBranch}?`))) {
      say({ issue: n, outcome: "skipped", message: `#${n}: no PR opened` });
      continue;
    }
    const url = await openPullRequest(repo, n);
    say({ issue: n, pr: getIssue(repo, n).pr?.number ?? null, outcome: "opened", message: url, url });
  }
};

/** Pushes new commits of each issue to its open PR (`p` on the dashboard). */
export const pushIssues = async (repo: RepoContext, numbers: number[], io: OperationIo): Promise<void> => {
  const say = sayer(io);
  for (const n of numbers) {
    const issue = getIssue(repo, n);
    const prNumber = issue.pr?.number ?? null;
    // The rule first: no question about a push that would be refused or has nothing to send.
    const ahead = issue.pr?.state === "OPEN" ? await unpushedCount(repo, issue.branch) : null;
    const refusal = pushBlocker(issue, ahead);
    if (refusal?.code === "nothing-to-push") {
      say({ issue: n, pr: prNumber, outcome: "nothing-to-push", message: refusal.reason });
      continue;
    }
    enforce(refusal);
    if (!(await io.ask(`Push ${issue.branch} to PR #${prNumber}?`))) {
      say({ issue: n, pr: prNumber, outcome: "skipped", message: `#${n}: not pushed` });
      continue;
    }
    const message = await pushToPullRequest(repo, n);
    say({ issue: n, pr: prNumber, outcome: "pushed", message });
  }
};

/** Sends each PR's problems back to its fixer (`f` on the PRs tab). Takes PR numbers. */
export const sendBackPrs = async (repo: RepoContext, numbers: number[], io: OperationIo): Promise<void> => {
  const say = sayer(io);
  for (const n of numbers) {
    const pr = await fetchPullRequest(repo, n);
    const issue = trackedIssueForPr(repo, pr);
    const inputs = feedbackInputs(repo, pr);
    const reasons = feedbackReasons(inputs);
    enforce(sendBackBlocker(pr, issue, reasons));
    if (!issue) continue;
    if (!(await io.ask(`Send PR #${n} back to #${issue.number}'s fixer (${describeReasons(reasons)})?`))) {
      say({ issue: issue.number, pr: n, outcome: "skipped", message: `PR #${n}: not sent back` });
      continue;
    }
    await sendPrBack(repo, issue, inputs);
    say({
      issue: issue.number,
      pr: n,
      outcome: "sent-back",
      message: `PR #${n} sent back to #${issue.number} (${describeReasons(reasons)}) — push #${issue.number} once it is verified`,
    });
  }
};

/** Starts an AI review of each PR with the pr-review skill (enter on the PRs tab). Reads only. */
export const reviewPrs = async (repo: RepoContext, numbers: number[], io: OperationIo): Promise<void> => {
  for (const n of numbers) {
    const pr = await fetchPullRequest(repo, n);
    enforce(prReviewBlocker(pr, prReviewState(repo, n), prReviewSkillInstalled(repo)));
    await startPrReview(repo, pr);
    sayer(io)({ pr: n, outcome: "started", message: `PR #${n} AI review started — tmux ${repo.tmuxSession}:pr-${n}` });
  }
};

/** Stops each PR's running AI review (`c` on the PRs tab): its session closes and the slot frees. */
export const cancelPrReviews = async (repo: RepoContext, numbers: number[], io: OperationIo): Promise<void> => {
  for (const n of numbers) {
    await cancelPrReview(repo, n);
    sayer(io)({ pr: n, outcome: "cancelled", message: `PR #${n}: AI review cancelled — its session was closed` });
  }
};

/** Approves (unless it's yours) and merges a PR a finished AI review cleared (`m` on the PRs tab). `--admin` only with config `adminMerge`. */
export const mergePrs = async (repo: RepoContext, numbers: number[], io: OperationIo): Promise<void> => {
  const say = sayer(io);
  for (const n of numbers) {
    const pr = await fetchPullRequest(repo, n);
    const refusal = mergeBlocker(pr, prReviewState(repo, n));
    if (refusal) {
      const hint =
        refusal.code === "no-review" || refusal.code === "review-outdated" ? " — review it (again) first" : "";
      throw new Refused({ code: refusal.code, reason: `Not merging PR #${n}: ${refusal.reason}${hint}` });
    }
    const plan = await planMerge(repo, pr);
    if (plan.conflict) throw new Refused({ code: "conflict", reason: `Not merging PR #${n}: ${plan.conflict}` });
    const steps = [
      plan.approve ? "approve it as you" : "",
      plan.auto
        ? `turn on auto-merge (${plan.method})`
        : `merge it into ${pr.baseRefName} (${plan.method}${plan.admin ? ", --admin past the branch rules" : ""})`,
    ].filter(Boolean);
    if (!(await io.ask(`PR #${n}: ${steps.join(", then ")}?`))) {
      say({ pr: n, outcome: "skipped", message: `PR #${n}: not merged` });
      continue;
    }
    const message = await mergePullRequest(repo, pr, plan);
    say({ pr: n, outcome: plan.auto ? "auto-merge" : "merged", message, url: pr.url });
  }
};

// ── Finder ─────────────────────────────────────────────────────────────────

/** Drafts waiting for the user (with `all`, opened and rejected ones too), the run going or last, and the accept rate. */
export const draftList = (repo: RepoContext, all = false): DraftListJson => {
  const drafts = readDrafts(repo);
  const run = latestRun(repo);
  const rates = acceptRates(drafts);
  return {
    v: JSON_VERSION,
    repo: { slug: repo.slug, root: repo.root, base: repo.defaultBranch },
    run: run && findRunJson(run, findCost(repo, run)),
    drafts: drafts.filter((d) => all || d.status === "pending").map((d) => draftJson(d, draftFile(repo, d.id))),
    rate: { ...rates.all, byLens: rates.byLens },
  };
};

type FindRequest = { lenses: string[]; focus: string | null };

/** Starts a find run on the base branch. Reads only: its findings become local drafts. */
export const findIssues = async (repo: RepoContext, request: FindRequest, io: OperationIo): Promise<void> => {
  const unknown = request.lenses.filter((l) => !isLens(l));
  if (unknown.length > 0) {
    throw new Refused({
      code: "unknown-lens",
      reason: `unknown lens "${unknown.join('", "')}" — one of: ${LENSES.join(", ")}`,
    });
  }
  const run = await startFind(repo, { lenses: request.lenses.filter(isLens), focus: request.focus });
  // Like every session hand-off, the run is moved on by whoever runs the automation.
  const moved = automationOwner(repo)
    ? "its drafts show in `issues drafts` when it is done"
    : "nobody runs the automation: open the dashboard or `issues watch`, or its findings are never collected";
  sayer(io)({
    outcome: "started",
    message: `find run started (${run.lenses.join(", ")}) at ${run.headSha.slice(0, 7)} — tmux ${repo.tmuxSession}:${findWindow(run)} · ${moved}`,
  });
};

/** Stops the find run that is going; what it had found is thrown away. */
export const cancelFindRun = async (repo: RepoContext, io: OperationIo): Promise<void> => {
  await cancelFind(repo);
  sayer(io)({ outcome: "cancelled", message: "find run cancelled — its sessions were closed, nothing kept" });
};

/** Rejects drafts: they stay as what the next run is told not to report again. */
export const rejectDrafts = (repo: RepoContext, ids: number[], note: string, io: OperationIo): void => {
  for (const id of ids) {
    const draft = rejectDraft(repo, id, note);
    sayer(io)({ outcome: "rejected", message: `draft ${id} rejected: ${draft.title}` });
  }
};

/** Opens drafts as GitHub issues, as the user. Each is shown in full before it is asked about. */
export const openDrafts = async (
  repo: RepoContext,
  ids: number[],
  allowPublic: boolean,
  io: OperationIo,
): Promise<void> => {
  const say = sayer(io);
  for (const id of ids) {
    // The rules first: no question about a draft that would be refused.
    const { title, body } = draftToOpen(repo, id, allowPublic);
    const labels = repo.config.finder?.labels ?? [];
    const how = labels.length > 0 ? ` with label${labels.length === 1 ? "" : "s"} ${labels.join(", ")}` : "";
    if (!(await io.ask(`${title}\n\n${body}\n\nOpen this as an issue on ${repo.slug}${how}?`))) {
      say({ outcome: "skipped", message: `draft ${id}: not opened` });
      continue;
    }
    const opened = await openDraft(repo, id, allowPublic, { title, body });
    say({
      issue: opened.issue?.number ?? null,
      outcome: "opened",
      message: opened.issue
        ? `draft ${id} opened as #${opened.issue.number}: ${opened.issue.url}`
        : `draft ${id} opened — gh did not say which issue it became`,
      url: opened.issue?.url ?? null,
    });
  }
};
