import { describe, expect, test } from "bun:test";
import type { PullRequestSummary } from "../src/github";
import type { PrReviewState } from "../src/pr-review/pr-review";
import {
  autoSettleDue,
  cancelReviewBlocker,
  mergeBlocker,
  messageBlocker,
  openPrBlocker,
  prReviewBlocker,
  pushBlocker,
  reverifyBlocker,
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
