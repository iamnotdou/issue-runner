import { execOrThrow } from "./exec";
import type { RepoContext } from "./repo";
import type { PrChecks, PrInfo } from "./state";

export type GithubIssue = {
  number: number;
  title: string;
  body: string;
  url: string;
  state: string;
  labels: { name: string }[];
  comments: { author: { login: string }; body: string }[];
};

export type IssueSummary = {
  number: number;
  title: string;
  body: string;
  updatedAt: string;
  author: { login: string };
  assignees: { login: string }[];
  labels: { name: string; color: string }[];
};

const gh = (repo: RepoContext, args: string[]): Promise<string> =>
  execOrThrow(["gh", ...args, "--repo", repo.slug], repo.root);

export const listOpenIssues = async (repo: RepoContext): Promise<IssueSummary[]> =>
  JSON.parse(
    await gh(repo, [
      "issue",
      "list",
      "--state",
      "open",
      "--limit",
      "1000",
      "--json",
      "number,title,body,updatedAt,author,assignees,labels",
    ]),
  ) as IssueSummary[];

/** Open issues by number and title only: what a find run is told is already known. */
export const listOpenIssueTitles = async (repo: RepoContext): Promise<{ number: number; title: string }[]> =>
  JSON.parse(await gh(repo, ["issue", "list", "--state", "open", "--limit", "300", "--json", "number,title"]));

/** Open issues carrying `label` (numbers, titles and labels: enough to start them). */
export const listLabelledIssues = async (
  repo: RepoContext,
  label: string,
): Promise<{ number: number; title: string; labels: { name: string }[] }[]> =>
  JSON.parse(
    await gh(repo, [
      "issue",
      "list",
      "--state",
      "open",
      "--label",
      label,
      "--limit",
      "200",
      "--json",
      "number,title,labels",
    ]),
  );

export type RawCheck = { conclusion?: string | null; status?: string | null; state?: string | null };
type RawPr = {
  number: number;
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  isDraft: boolean;
  headRefName: string;
  statusCheckRollup: RawCheck[] | null;
};

export const summarizeChecks = (checks: RawCheck[] | null): PrChecks => {
  if (!checks || checks.length === 0) return "none";
  const results = checks.map((c) => (c.conclusion || c.state || c.status || "").toUpperCase());
  if (
    results.some((r) =>
      ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(r),
    )
  ) {
    return "fail";
  }
  if (results.some((r) => ["", "PENDING", "QUEUED", "IN_PROGRESS", "WAITING", "EXPECTED", "REQUESTED"].includes(r))) {
    return "pending";
  }
  return "pass";
};

/** Every PR whose head is an issue-runner branch, keyed by branch name. */
export const listRunnerPullRequests = async (repo: RepoContext): Promise<Map<string, PrInfo>> => {
  const raw = JSON.parse(
    await gh(repo, [
      "pr",
      "list",
      "--state",
      "all",
      "--limit",
      "200",
      "--search",
      "head:fix/issue-",
      "--json",
      "number,url,state,isDraft,headRefName,statusCheckRollup",
    ]),
  ) as RawPr[];
  const byBranch = new Map<string, PrInfo>();
  // Newest first from gh; keep the first PR seen for each branch.
  for (const pr of raw) {
    if (byBranch.has(pr.headRefName)) continue;
    byBranch.set(pr.headRefName, {
      number: pr.number,
      url: pr.url,
      state: pr.state,
      isDraft: pr.isDraft,
      checks: summarizeChecks(pr.statusCheckRollup),
    });
  }
  return byBranch;
};

type CreatePullRequestParams = { base: string; head: string; title: string; bodyFile: string; draft: boolean };

export const createPullRequest = async (repo: RepoContext, params: CreatePullRequestParams): Promise<string> => {
  const args = [
    "pr",
    "create",
    "--base",
    params.base,
    "--head",
    params.head,
    "--title",
    params.title,
    "--body-file",
    params.bodyFile,
  ];
  if (params.draft) args.push("--draft");
  return (await gh(repo, args)).trim();
};

type CreateIssueParams = { title: string; bodyFile: string; labels: string[] };

/** Opens an issue as the user and answers with its URL. */
export const createIssue = async (repo: RepoContext, params: CreateIssueParams): Promise<string> => {
  const args = ["issue", "create", "--title", params.title, "--body-file", params.bodyFile];
  for (const label of params.labels) args.push("--label", label);
  return (await gh(repo, args)).trim();
};

export const fetchIssue = async (repo: RepoContext, number: number): Promise<GithubIssue> =>
  JSON.parse(
    await gh(repo, ["issue", "view", String(number), "--json", "number,title,body,url,state,labels,comments"]),
  ) as GithubIssue;

export type PullRequestSummary = {
  number: number;
  title: string;
  body: string;
  url: string;
  author: { login: string };
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  mergedAt: string | null;
  /** MERGEABLE, CONFLICTING, or UNKNOWN while GitHub is still working it out. */
  mergeable: string;
  isDraft: boolean;
  /** APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED, or "" when no review is needed. */
  reviewDecision: string;
  updatedAt: string;
  additions: number;
  deletions: number;
  labels: { name: string; color: string }[];
  /** Set when auto-merge is on (GitHub merges it once checks and reviews pass). */
  autoMergeRequest: { enabledAt: string } | null;
  /** Issues the PR's description says it closes (`Fixes #n`, `closes #n`, …). */
  closesIssues: number[];
  checks: PrChecks;
};

type RawPullRequest = Omit<PullRequestSummary, "checks" | "closesIssues"> & { statusCheckRollup: RawCheck[] | null };

// GitHub's closing keywords. Read from the body because `gh pr list` (before
// 2.7x) has no closingIssuesReferences field; other repos' `owner/repo#n` are skipped.
const CLOSING = /(?<![\w/])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)\b/gi;

export const closingIssuesOf = (body: string): number[] => [
  ...new Set([...body.matchAll(CLOSING)].map((m) => Number(m[1]))),
];

const PR_FIELDS =
  "number,title,body,url,author,headRefName,headRefOid,baseRefName,state,mergedAt,mergeable,isDraft,reviewDecision,updatedAt,additions,deletions,labels,autoMergeRequest,statusCheckRollup";

const MERGED_SHOWN = 40;

const listPullRequests = async (
  repo: RepoContext,
  state: "open" | "merged",
  limit: number,
): Promise<PullRequestSummary[]> => {
  const raw = JSON.parse(
    await gh(repo, ["pr", "list", "--state", state, "--limit", String(limit), "--json", PR_FIELDS]),
  ) as RawPullRequest[];
  return raw.map(({ statusCheckRollup, ...pr }) => ({
    ...pr,
    closesIssues: closingIssuesOf(pr.body ?? ""),
    checks: summarizeChecks(statusCheckRollup),
  }));
};

/**
 * Every open PR on the repo (newest first, not only issue-runner's), then the
 * most recently merged ones, newest merge first.
 */
export const listOpenPullRequests = async (repo: RepoContext): Promise<PullRequestSummary[]> => {
  const [open, merged] = await Promise.all([
    listPullRequests(repo, "open", 500),
    listPullRequests(repo, "merged", MERGED_SHOWN),
  ]);
  merged.sort((a, b) => (b.mergedAt ?? "").localeCompare(a.mergedAt ?? ""));
  return [...open, ...merged];
};

/** One PR by number, any state. */
export const fetchPullRequest = async (repo: RepoContext, number: number): Promise<PullRequestSummary> => {
  const { statusCheckRollup, ...pr } = JSON.parse(
    await gh(repo, ["pr", "view", String(number), "--json", PR_FIELDS]),
  ) as RawPullRequest;
  return { ...pr, closesIssues: closingIssuesOf(pr.body ?? ""), checks: summarizeChecks(statusCheckRollup) };
};

/** Mergeability right now (GitHub recomputes it as the base moves). */
export const pullRequestMergeability = async (
  repo: RepoContext,
  number: number,
): Promise<{ mergeable: string; mergeStateStatus: string }> =>
  JSON.parse(await gh(repo, ["pr", "view", String(number), "--json", "mergeable,mergeStateStatus"])) as {
    mergeable: string;
    mergeStateStatus: string;
  };
