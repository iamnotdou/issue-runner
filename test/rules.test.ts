import { describe, expect, test } from "bun:test";
import type { PullRequestSummary } from "../src/github";
import type { PrReviewState } from "../src/pr-review/pr-review";
import {
  autoPushDue,
  autoSendBackDecision,
  autoSettleDue,
  cancelFindBlocker,
  cancelReviewBlocker,
  decideDraftBlocker,
  findBlocker,
  isPlanReady,
  mergeBlocker,
  messageBlocker,
  openDraftBlocker,
  openPrBlocker,
  planBlocker,
  prReviewBlocker,
  pushBlocker,
  releaseBlocker,
  retryBlocker,
  reverifyBlocker,
  scheduledFindBlocker,
  sendBackBlocker,
} from "../src/rules";
import type { TrackedIssue } from "../src/state";

const issue = (patch: Partial<TrackedIssue> = {}): TrackedIssue => ({
  number: 7,
  title: "Fix it",
  url: "",
  status: "verified",
  branch: "fix/issue-7",
  worktree: "/tmp/wt",
  skill: "fix",
  pendingSkill: null,
  fixerSessionId: "s",
  verifierSessionId: null,
  verdict: "pass",
  pr: { number: 70, url: "", state: "OPEN", isDraft: false, checks: "pass" },
  round: 1,
  note: null,
  parked: null,
  sessions: [],
  budget: null,
  prRounds: 0,
  sentBackFor: null,
  settledAt: null,
  keepAfterMerge: false,
  updatedAt: "2026-11-11T00:00:00Z",
  ...patch,
});

const pr = (patch: Partial<PullRequestSummary> = {}): PullRequestSummary => ({
  number: 70,
  title: "Fix it",
  body: "",
  url: "",
  author: { login: "me" },
  headRefName: "fix/issue-7",
  headRefOid: "abc",
  baseRefName: "main",
  state: "OPEN",
  mergedAt: null,
  mergeable: "MERGEABLE",
  isDraft: false,
  reviewDecision: "",
  updatedAt: "",
  additions: 1,
  deletions: 0,
  labels: [],
  autoMergeRequest: null,
  closesIssues: [7],
  checks: "pass",
  ...patch,
});

const review = (patch: Partial<PrReviewState> = {}): PrReviewState => ({
  phase: "done",
  kind: "merge",
  verdict: "MERGE",
  headSha: "abc",
  startedAt: "",
  report: null,
  window: "pr-70",
  ...patch,
});

describe("mergeBlocker", () => {
  test("a finished MERGE review of the current head may merge", () => {
    expect(mergeBlocker(pr(), review())).toBeNull();
  });

  test.each([
    ["not-open", pr({ state: "MERGED" }), review()],
    ["draft", pr({ isDraft: true }), review()],
    ["no-review", pr(), null],
    ["no-review", pr(), review({ phase: "running", kind: null })],
    ["review-not-merge", pr(), review({ kind: "changes", verdict: "CHANGES: add a test" })],
    ["review-outdated", pr({ headRefOid: "def" }), review()],
    ["auto-merge-on", pr({ autoMergeRequest: { enabledAt: "" } }), review()],
  ] as const)("refuses: %s", (code, p, r) => {
    expect(mergeBlocker(p, r)?.code).toBe(code);
  });

  test("names the verdict it refuses on", () => {
    expect(mergeBlocker(pr(), review({ kind: "blocked", verdict: "BLOCKED: conflicts" }))?.reason).toBe(
      "the AI review says BLOCKED: conflicts",
    );
  });
});

describe("pushBlocker", () => {
  test("pushes a verified issue's new commits", () => {
    expect(pushBlocker(issue(), 2)).toBeNull();
  });

  test("pushes when the count is unknown", () => {
    expect(pushBlocker(issue(), null)).toBeNull();
  });

  test("nothing to push comes before busy", () => {
    expect(pushBlocker(issue({ status: "fixing" }), 0)?.code).toBe("nothing-to-push");
  });

  test.each(["fixing", "verifying"] as const)("refuses while %s", (status) => {
    expect(pushBlocker(issue({ status }), 1)?.code).toBe("busy");
  });

  test("refuses without an open PR", () => {
    expect(pushBlocker(issue({ pr: null }), 1)?.code).toBe("no-open-pr");
    expect(
      pushBlocker(issue({ pr: { number: 70, url: "", state: "MERGED", isDraft: false, checks: "pass" } }), 1)?.code,
    ).toBe("no-open-pr");
  });
});

describe("openPrBlocker", () => {
  test("opens for a fix with no PR", () => {
    expect(openPrBlocker(issue({ pr: null }))).toBeNull();
  });

  test("refuses a merged PR and an investigation", () => {
    expect(
      openPrBlocker(issue({ pr: { number: 70, url: "", state: "MERGED", isDraft: false, checks: "pass" } }))?.code,
    ).toBe("merged");
    expect(openPrBlocker(issue({ pr: null, skill: "investigate" }))?.code).toBe("read-only");
  });
});

describe("sendBackBlocker", () => {
  test("sends back an idle issue-runner PR with a reason", () => {
    expect(sendBackBlocker(pr(), issue(), ["ci"])).toBeNull();
  });

  test("refuses PRs made elsewhere, busy issues, and nothing to fix — in that order", () => {
    expect(sendBackBlocker(pr({ state: "CLOSED" }), issue(), ["ci"])?.code).toBe("not-open");
    expect(sendBackBlocker(pr(), null, [])?.code).toBe("not-runner-pr");
    expect(sendBackBlocker(pr(), issue({ status: "verifying" }), [])?.code).toBe("busy");
    expect(sendBackBlocker(pr(), issue(), [])?.code).toBe("nothing-to-send");
  });
});

describe("prReviewBlocker", () => {
  test("reviews an open PR when the skill is there", () => {
    expect(prReviewBlocker(pr(), review(), true)).toBeNull();
  });

  test("refuses a merged PR, a missing skill, and a review still running", () => {
    expect(prReviewBlocker(pr({ state: "MERGED" }), null, true)?.code).toBe("not-open");
    expect(prReviewBlocker(pr(), null, false)?.code).toBe("no-skill");
    expect(prReviewBlocker(pr(), review({ phase: "running" }), true)?.code).toBe("running");
  });
});

describe("messageBlocker", () => {
  test("a started fixer can be messaged, also a blocked or failed one", () => {
    expect(messageBlocker(issue())).toBeNull();
    expect(messageBlocker(issue({ status: "blocked" }))).toBeNull();
    expect(messageBlocker(issue({ status: "fixing" }))).toBeNull();
  });

  test("not before it started, not while the verifier judges, not once settled", () => {
    expect(messageBlocker(issue({ fixerSessionId: null }))?.code).toBe("no-session");
    expect(messageBlocker(issue({ status: "verifying" }))?.code).toBe("verifying");
    expect(messageBlocker(issue({ settledAt: "x" }))?.code).toBe("settled");
  });
});

describe("reverifyBlocker", () => {
  test("not while a session works on the branch", () => {
    expect(reverifyBlocker(issue())).toBeNull();
    expect(reverifyBlocker(issue({ status: "fixing" }))?.code).toBe("busy");
    expect(reverifyBlocker(issue({ status: "verifying" }))?.code).toBe("busy");
  });
});

describe("autoSettleDue", () => {
  const merged = { number: 70, url: "", state: "MERGED" as const, isDraft: false, checks: "pass" as const };

  test("a merged, idle issue settles by itself", () => {
    expect(autoSettleDue(issue({ pr: merged }))).toBe(true);
  });

  test("an open PR stays", () => {
    expect(autoSettleDue(issue())).toBe(false);
  });

  test("not while a session works on it", () => {
    expect(autoSettleDue(issue({ pr: merged, status: "fixing" }))).toBe(false);
    expect(autoSettleDue(issue({ pr: merged, status: "verifying" }))).toBe(false);
  });

  test("not once you brought it back, nor twice", () => {
    expect(autoSettleDue(issue({ pr: merged, keepAfterMerge: true }))).toBe(false);
    expect(autoSettleDue(issue({ pr: merged, settledAt: "2026-11-12T00:00:00Z" }))).toBe(false);
  });
});

describe("cancelReviewBlocker", () => {
  const review = (phase: PrReviewState["phase"]): PrReviewState => ({
    phase,
    kind: null,
    verdict: null,
    headSha: "abc",
    startedAt: "2026-11-11T00:00:00Z",
    report: null,
    window: "pr-70",
  });

  test("a running review can be cancelled", () => {
    expect(cancelReviewBlocker(70, review("running"))).toBeNull();
  });

  test("nothing to cancel when it finished, stopped, or never ran", () => {
    expect(cancelReviewBlocker(70, review("done"))?.code).toBe("not-running");
    expect(cancelReviewBlocker(70, review("ended"))?.code).toBe("not-running");
    expect(cancelReviewBlocker(70, null)?.code).toBe("not-running");
  });
});

describe("parked issues", () => {
  const parked = (code: NonNullable<TrackedIssue["parked"]>["code"], patch: Partial<TrackedIssue> = {}): TrackedIssue =>
    issue({ status: "blocked", parked: { code, at: "2026-12-08T00:00:00Z" }, ...patch });

  test("the automation may act on an issue until it parks", () => {
    expect(retryBlocker(issue())).toBeNull();
    expect(retryBlocker(parked("rounds"))?.code).toBe("parked");
    expect(retryBlocker(parked("cost"))?.reason).toContain("over budget");
  });

  test("only a parked issue can be released", () => {
    expect(releaseBlocker(issue())?.code).toBe("not-parked");
    for (const code of ["rounds", "no-verdict", "session-lost", "setup", "cost", "pr-rounds"] as const) {
      expect(releaseBlocker(parked(code))).toBeNull();
    }
  });

  test("a fixer waiting for an answer needs the answer, not a release", () => {
    const refusal = releaseBlocker(parked("fixer-blocked", { note: "which API?" }));
    expect(refusal?.code).toBe("needs-answer");
    expect(refusal?.reason).toContain("which API?");
  });

  test("a settled issue is unsettled first", () => {
    expect(releaseBlocker(parked("rounds", { settledAt: "2026-12-08T00:00:00Z" }))?.code).toBe("settled");
  });
});

describe("automatic PR follow-up", () => {
  const withPr = (patch: Partial<TrackedIssue> = {}): TrackedIssue => issue({ status: "verified", ...patch });

  test("problems on a PR whose work is all pushed go back to the fixer", () => {
    expect(autoSendBackDecision(withPr(), "head1", ["ci"], 0, 2)).toBe("send");
  });

  test("nothing to send, nothing sent", () => {
    expect(autoSendBackDecision(withPr(), "head1", [], 0, 2)).toBeNull();
  });

  test("never twice for the same PR head: the fix has to reach the PR first", () => {
    expect(autoSendBackDecision(withPr({ sentBackFor: "head1", prRounds: 1 }), "head1", ["ci"], 0, 2)).toBeNull();
    expect(autoSendBackDecision(withPr({ sentBackFor: "head1", prRounds: 1 }), "head2", ["ci"], 0, 2)).toBe("send");
  });

  test("waits while commits are not pushed, or git can't say", () => {
    expect(autoSendBackDecision(withPr(), "head1", ["ci"], 2, 2)).toBeNull();
    expect(autoSendBackDecision(withPr(), "head1", ["ci"], null, 2)).toBeNull();
  });

  test("waits while a session works; leaves parked, settled and read-only issues alone", () => {
    expect(autoSendBackDecision(withPr({ status: "fixing" }), "h", ["ci"], 0, 2)).toBeNull();
    expect(autoSendBackDecision(withPr({ status: "verifying" }), "h", ["ci"], 0, 2)).toBeNull();
    expect(autoSendBackDecision(withPr({ parked: { code: "rounds", at: "t" } }), "h", ["ci"], 0, 2)).toBeNull();
    expect(autoSendBackDecision(withPr({ settledAt: "t" }), "h", ["ci"], 0, 2)).toBeNull();
    expect(autoSendBackDecision(withPr({ skill: "investigate" }), "h", ["ci"], 0, 2)).toBeNull();
    expect(autoSendBackDecision(withPr({ fixerSessionId: null }), "h", ["ci"], 0, 2)).toBeNull();
    expect(autoSendBackDecision(withPr({ pr: null }), "h", ["ci"], 0, 2)).toBeNull();
  });

  test("after maxRounds automatic send-backs it parks instead", () => {
    expect(autoSendBackDecision(withPr({ prRounds: 2, sentBackFor: "old" }), "new", ["ci"], 0, 2)).toBe("park");
  });

  test("only verified, unparked work with new commits is pushed", () => {
    expect(autoPushDue(withPr(), 2)).toBe(true);
    expect(autoPushDue(withPr(), 0)).toBe(false);
    expect(autoPushDue(withPr(), null)).toBe(false);
    expect(autoPushDue(withPr({ status: "fixed" }), 2)).toBe(false);
    expect(autoPushDue(withPr({ status: "fixing" }), 2)).toBe(false);
    expect(autoPushDue(withPr({ parked: { code: "pr-rounds", at: "t" } }), 2)).toBe(false);
    expect(autoPushDue(withPr({ pr: null }), 2)).toBe(false);
  });
});

describe("over budget", () => {
  const overBudget = issue({ status: "blocked", parked: { code: "cost", at: "t", was: "fixing" } });

  test("moves only through a release: a message, a new verification or a send-back is refused", () => {
    expect(messageBlocker(overBudget)?.code).toBe("over-budget");
    expect(reverifyBlocker(overBudget)?.code).toBe("over-budget");
    expect(releaseBlocker(overBudget)).toBeNull();
  });

  test("other parked issues can still be acted on by hand", () => {
    const outOfRounds = issue({ status: "failed", parked: { code: "rounds", at: "t" } });
    expect(messageBlocker(outOfRounds)).toBeNull();
    expect(reverifyBlocker(outOfRounds)).toBeNull();
  });

  test("an issue waiting for a slot is not sent back by the automation", () => {
    expect(autoSendBackDecision(issue({ status: "queued", pendingSkill: "fix" }), "h", ["ci"], 0, 2)).toBeNull();
  });
});

describe("plan gate", () => {
  const investigation = (patch: Partial<TrackedIssue> = {}): TrackedIssue =>
    issue({ skill: "investigate", status: "fixed", verdict: null, pr: null, ...patch });

  test("a finished investigation is a plan waiting for a decision", () => {
    expect(isPlanReady(investigation())).toBe(true);
    expect(planBlocker(investigation())).toBeNull();
  });

  test("not while it is still being looked into", () => {
    expect(isPlanReady(investigation({ status: "fixing" }))).toBe(false);
    expect(planBlocker(investigation({ status: "fixing" }))?.code).toBe("not-ready");
  });

  test("a fix is not a plan", () => {
    expect(isPlanReady(issue({ status: "fixed" }))).toBe(false);
    expect(planBlocker(issue({ status: "fixed" }))?.code).toBe("not-a-plan");
  });

  test("a settled investigation is unsettled first", () => {
    expect(isPlanReady(investigation({ settledAt: "t" }))).toBe(false);
    expect(planBlocker(investigation({ settledAt: "t" }))?.code).toBe("settled");
  });
});

describe("finder rules", () => {
  const ok = { running: false, freeSlot: true, pending: 0, maxPending: 10 };

  test("a find run: one at a time, within the slots, not while drafts pile up", () => {
    expect(findBlocker(ok)).toBeNull();
    expect(findBlocker({ ...ok, running: true })?.code).toBe("find-running");
    expect(findBlocker({ ...ok, freeSlot: false })?.code).toBe("no-slot");
    expect(findBlocker({ ...ok, pending: 10 })?.code).toBe("too-many-drafts");
    expect(findBlocker({ ...ok, pending: 9 })).toBeNull();
    expect(cancelFindBlocker(false)?.code).toBe("find-not-running");
    expect(cancelFindBlocker(true)).toBeNull();
  });

  const draft = { id: 3, status: "pending" as const, private: false, issue: null };
  const open = { allowPublic: false, repoPrivate: false, readable: true };

  test("only a waiting draft is opened or rejected", () => {
    expect(decideDraftBlocker(draft)).toBeNull();
    expect(decideDraftBlocker({ ...draft, status: "opened", issue: { number: 9 } })?.reason).toContain("#9");
    expect(decideDraftBlocker({ ...draft, status: "rejected" })?.code).toBe("draft-rejected");
  });

  test("a security finding is not opened on a public repo without --public", () => {
    expect(openDraftBlocker(draft, open)).toBeNull();
    expect(openDraftBlocker({ ...draft, private: true }, open)?.code).toBe("draft-private");
    expect(openDraftBlocker({ ...draft, private: true }, { ...open, allowPublic: true })).toBeNull();
    expect(openDraftBlocker({ ...draft, private: true }, { ...open, repoPrivate: true })).toBeNull();
    expect(openDraftBlocker(draft, { ...open, readable: false })?.code).toBe("draft-unreadable");
    expect(openDraftBlocker({ ...draft, status: "rejected" }, { ...open, allowPublic: true })?.code).toBe(
      "draft-rejected",
    );
  });

  test("a scheduled run waits its interval, also after a failed try, and never ahead of an issue", () => {
    const hour = 3_600_000;
    const due = { ...ok, everyHours: 6, now: 100 * hour, lastStartedAt: 90 * hour, lastFailedAt: null, waiting: false };
    expect(scheduledFindBlocker(due)).toBeNull();
    expect(scheduledFindBlocker({ ...due, lastStartedAt: null })).toBeNull();
    expect(scheduledFindBlocker({ ...due, lastStartedAt: 95 * hour })?.code).toBe("not-due");
    expect(scheduledFindBlocker({ ...due, lastFailedAt: 99 * hour })?.code).toBe("not-due");
    expect(scheduledFindBlocker({ ...due, waiting: true })?.code).toBe("issues-waiting");
    expect(scheduledFindBlocker({ ...due, pending: 10 })?.code).toBe("too-many-drafts");
    expect(scheduledFindBlocker({ ...due, freeSlot: false })?.code).toBe("no-slot");
  });
});
