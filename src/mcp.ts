// `issues mcp`: issue-runner as an MCP server on stdio, for Claude Code and
// other MCP clients. Few tools, each one an outcome (status, details, start,
// open/push a PR, review, send back, merge), all calling src/operations.ts,
// so the rules are the CLI's and the dashboard's. Results are the same
// versioned JSON as `--json`. The client's own permission prompt is the
// confirmation: tools that act on GitHub say so in their annotations, and
// merge_pr is marked destructive.
//
// While it runs it also keeps the automation going (verifier hand-off, the
// waiting queue, PR refresh), unless another process already does (src/lock.ts).
import { existsSync, readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { maxSessionsOf } from "./config";
import { issueCost } from "./cost";
import { eventsAfter, parseSince, readEvents } from "./events";
import type { ActionResultJson } from "./json";
import { actionReport, eventJson, issueJson, issueListJson, JSON_VERSION, prListJson } from "./json";
import { issueFiles, syncSessions } from "./launch";
import { refreshPullRequests } from "./lifecycle";
import { automationOwner } from "./lock";
import type { OperationIo } from "./operations";
import {
  approvePlans,
  cancelFindRun,
  cancelPrReviews,
  draftList,
  findIssues,
  mergePrs,
  messageFixers,
  openDrafts,
  openPrs,
  pullRequests,
  pushIssues,
  rejectDrafts,
  rejectPlans,
  releaseIssues,
  reverifyIssues,
  reviewPrs,
  sendBackPrs,
  settleIssues,
  startIssues,
  trackedIssues,
} from "./operations";
import { prReviewReportFile } from "./pr-review/pr-review";
import type { RepoContext } from "./repo";
import { Refused } from "./rules";
import { listSkills } from "./skills";
import { getIssue } from "./state";

const MAX_TEXT = 20_000;
/** The longest an `activity` call waits for news: under the usual MCP client timeouts. */
const MAX_WAIT_SECONDS = 300;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const json = (value: unknown, isError = false): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  ...(isError ? { isError: true } : {}),
});

/** A report file, cut to a size an agent can read in one go. */
const readText = (file: string): string | null => {
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8");
  return text.length > MAX_TEXT
    ? `${text.slice(0, MAX_TEXT)}\n… (cut at ${MAX_TEXT} characters; full file: ${file})`
    : text;
};

/** Runs an operation and answers with its action report — also when a rule refuses or it fails. */
const act = async (command: string, run: (io: OperationIo) => Promise<void>): Promise<ToolResult> => {
  const results: ActionResultJson[] = [];
  // The client asked the user before calling the tool: that is the confirmation.
  const io: OperationIo = { ask: async () => true, say: (r) => results.push(r) };
  try {
    await run(io);
    return json(actionReport(command, results));
  } catch (e: unknown) {
    const reason = e instanceof Error ? e.message : String(e);
    return json(actionReport(command, results, { code: e instanceof Refused ? e.code : null, reason }), true);
  }
};

/** Read-only tools: a failure is an error result, not a crash. */
const read = async (run: () => unknown | Promise<unknown>): Promise<ToolResult> => {
  try {
    return json(await run());
  } catch (e: unknown) {
    return json({ v: JSON_VERSION, error: e instanceof Error ? e.message : String(e) }, true);
  }
};

const issueNumber = z.number().int().positive();
const prNumber = z.number().int().positive();

/**
 * Started by a Claude session that issue-runner launched (fixer, verifier,
 * review, explain): its launcher sets ISSUE_RUNNER_SESSION. Those sessions run
 * without permission prompts, so nothing would ask before a tool acts — they
 * get the read-only tools only, and no automation.
 */
export const insideSession = (env: NodeJS.ProcessEnv = process.env): boolean =>
  !!(env.ISSUE_RUNNER_SESSION || env.ISSUE_RUNNER_ISSUE || env.PR_REVIEW_REPORT);

type McpServerOptions = { readOnly?: boolean };

export const createMcpServer = (
  repo: RepoContext,
  { readOnly = insideSession() }: McpServerOptions = {},
): McpServer => {
  /** Tools that change something; removed in read-only mode. */
  const acting: { remove: () => void }[] = [];
  const server = new McpServer(
    { name: "issue-runner", version: "0.5.0" },
    {
      instructions: [
        `issue-runner for ${repo.slug}: GitHub issue → git worktree → Claude Code fixer session in tmux → verifier session → PR → AI review (pr-review skill) → merge.`,
        "Start with work_status. Sessions run for minutes: after start_issues, check work_status or activity later rather than waiting.",
        "Rules hold for every tool (a refusal comes back as an error with a `code`): merge_pr merges only what a finished AI review of the PR's current head cleared, and never bypasses branch protection.",
        "open_pr, push_to_pr, merge_pr and open_draft act on GitHub as the user: call them only when the user asked for that specific action.",
        "find_issues looks for new problems on the base branch and leaves local drafts (list_drafts); a draft becomes a GitHub issue only through open_draft.",
        ...(readOnly
          ? [
              "Read-only here: this is an issue-runner session (ISSUE_RUNNER_SESSION is set), so only the tools that look are offered.",
            ]
          : []),
      ].join("\n"),
    },
  );

  server.registerTool(
    "work_status",
    {
      title: "Work status",
      description:
        "Every tracked issue with its status (queued, fixing, fixed, verifying, verified, failed, blocked), verifier verdict, round and PR, plus the skills a session can start with, how many sessions may run at once, and who runs the automation.",
      inputSchema: { all: z.boolean().optional().describe("Include settled (finished, hidden) issues") },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ all }) =>
      read(() => ({
        ...issueListJson(repo, trackedIssues(repo, all ?? false)),
        skills: listSkills(repo).map((s) => ({ name: s.name, description: s.description })),
        maxSessions: maxSessionsOf(repo.home),
        automation: automationOwner(repo),
      })),
  );

  server.registerTool(
    "issue_details",
    {
      title: "Issue details",
      description:
        "One tracked issue in full: its status and PR, the fixer's report and the verifier's report (what was changed, what was checked, why it failed).",
      inputSchema: { issue: issueNumber.describe("Issue number") },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ issue }) =>
      read(() => {
        const f = issueFiles(repo, issue);
        return {
          v: JSON_VERSION,
          issue: issueJson(getIssue(repo, issue), issueCost(repo, getIssue(repo, issue))),
          fixerReport: readText(f.report),
          verifierReport: readText(f.verifyReport),
          prFeedback: readText(f.prFeedback),
        };
      }),
  );

  server.registerTool(
    "list_prs",
    {
      title: "Pull requests",
      description:
        "Open PRs on the repo, each with its AI review verdict (and whether it is outdated), mergeBlocked (null when merge_pr would go ahead, else why not) and sendBack (what send_back would send its fixer).",
      inputSchema: { all: z.boolean().optional().describe("Include recently merged PRs") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ all }) => read(async () => prListJson(repo, await pullRequests(repo, all ?? false))),
  );

  server.registerTool(
    "pr_review_report",
    {
      title: "AI review report",
      description: "The full report the pr-review skill wrote for a PR (findings, verdict).",
      inputSchema: { pr: prNumber.describe("PR number") },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ pr }) =>
      read(() => ({ v: JSON_VERSION, pr, report: readText(prReviewReportFile(repo, pr)) ?? "no AI review yet" })),
  );

  server.registerTool(
    "activity",
    {
      title: "Activity",
      description:
        "What happened, oldest first: sessions started and done, verifier verdicts, PRs opened and pushed, checks, AI review verdicts, merges and refusals. `problem: true` marks things that went wrong. `last` is the id to pass as `after` next time. With `after` and `wait_seconds`, waits until something new happens (or the time runs out, with no events): call it in a loop to follow the work.",
      inputSchema: {
        since: z.string().optional().describe("ISO time, or a span back from now: 90s, 15m, 2h, 3d"),
        after: z
          .string()
          .optional()
          .describe("An event id from an earlier call: only the events after it, to pick up where you left off"),
        limit: z.number().int().positive().max(500).optional().describe("Most recent events to return (default 50)"),
        wait_seconds: z
          .number()
          .int()
          .min(0)
          .max(MAX_WAIT_SECONDS)
          .optional()
          .describe(`With \`after\`: wait up to this long for new events (max ${MAX_WAIT_SECONDS})`),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ since, after, limit, wait_seconds }) =>
      read(async () => {
        const from = since === undefined ? null : parseSince(since);
        if (since !== undefined && !from) throw new Error(`since: not a time or a span like 15m, 2h, 3d: ${since}`);
        const look = () => {
          const oldestFirst = readEvents(repo).reverse();
          return (after === undefined ? oldestFirst : eventsAfter(oldestFirst, after)).filter(
            (e) => !from || e.at >= from,
          );
        };
        let events = look();
        // Long poll: the agent waits here instead of polling, and wakes on the first new event.
        const until = Date.now() + (after === undefined ? 0 : (wait_seconds ?? 0)) * 1000;
        while (events.length === 0 && Date.now() < until) {
          await Bun.sleep(1000);
          events = look();
        }
        // Following with `after`: the oldest first, so a cut never skips any (the next call picks up from `last`).
        const shown = after === undefined ? events.slice(-(limit ?? 50)) : events.slice(0, limit ?? 50);
        return {
          v: JSON_VERSION,
          events: shown.map((e) => eventJson(repo, e)),
          last: shown.at(-1)?.id ?? after ?? null,
        };
      }),
  );

  server.registerTool(
    "list_drafts",
    {
      title: "Drafts",
      description:
        "Findings of `find_issues` waiting for the user: each with its lens, severity, place in the code, whether a sceptic session confirmed it (`checked`) and whether it is a security finding (`private`). Also the find run going now or the last one (phase, what it dropped and why) and how drafts were judged so far. With `draft`, that draft's full markdown too.",
      inputSchema: {
        all: z.boolean().optional().describe("Include opened and rejected drafts"),
        draft: z.number().int().positive().optional().describe("A draft id: also return its markdown"),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ all, draft }) =>
      read(() => {
        const list = draftList(repo, (all ?? false) || draft !== undefined);
        if (draft === undefined) return list;
        const one = list.drafts.find((d) => d.id === draft);
        if (!one) throw new Error(`no draft ${draft}`);
        return { v: list.v, draft: one, markdown: readText(one.file) };
      }),
  );

  acting.push(
    server.registerTool(
      "find_issues",
      {
        title: "Find issues",
        description:
          "Starts a find run: a session reads the base branch through the chosen lenses (bugs, checks, tests, todos, docs; default from config, else bugs and checks), a second sceptic session tries to disprove each finding, and what survives becomes a local draft. Nothing is written to GitHub. One run at a time; it takes minutes. Refused while the user has too many drafts waiting. Check list_drafts or activity later.",
        inputSchema: {
          lenses: z.array(z.string()).optional().describe("Lenses to look through; default from config"),
          focus: z.string().optional().describe("What to look at in particular, in plain words"),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async ({ lenses, focus }) =>
        act("find", (io) => findIssues(repo, { lenses: lenses ?? [], focus: focus ?? null }, io)),
    ),
  );

  acting.push(
    server.registerTool(
      "cancel_find",
      {
        title: "Cancel the find run",
        description: "Stops the find run that is going and closes its sessions. What it had found is thrown away.",
        inputSchema: {},
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async () => act("find", (io) => cancelFindRun(repo, io)),
    ),
  );

  acting.push(
    server.registerTool(
      "reject_draft",
      {
        title: "Reject a draft",
        description:
          "Rejects a draft: it is not opened, and later find runs are told not to report it again (the note says why, so the same idea in other words is recognised). Call it when the user said the finding is wrong or not wanted.",
        inputSchema: {
          draft: z.number().int().positive().describe("Draft id"),
          note: z.string().optional().describe("Why it is rejected, in plain words"),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async ({ draft, note }) => act("drafts", async (io) => rejectDrafts(repo, [draft], note ?? "", io)),
    ),
  );

  acting.push(
    server.registerTool(
      "open_draft",
      {
        title: "Open a draft as an issue",
        description:
          "Opens a draft as a GitHub issue, as the user, exactly as its markdown file reads now. Acts on GitHub as the user: only when they read this draft and asked to open it. A security finding (`private`) on a public repo is refused unless `public` is true, and that only when the user said to disclose it.",
        inputSchema: {
          draft: z.number().int().positive().describe("Draft id"),
          public: z.boolean().optional().describe("Open a security finding on a public repo anyway"),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      },
      async ({ draft, public: allowPublic }) =>
        act("drafts", (io) => openDrafts(repo, [draft], allowPublic ?? false, io)),
    ),
  );

  acting.push(
    server.registerTool(
      "start_issues",
      {
        title: "Start issues",
        description:
          "Starts (or resumes) a fixer session per issue in its own worktree; when it says DONE a verifier checks the work. Issues beyond the session limit wait and start as slots free up. Nothing is pushed.",
        inputSchema: {
          issues: z.array(issueNumber).min(1).describe("Issue numbers"),
          skill: z
            .string()
            .optional()
            .describe("Skill to start with (default fix; `investigate` only reads and reports)"),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ issues, skill }) => act("start", (io) => startIssues(repo, issues, skill ?? "fix", io)),
    ),
  );

  acting.push(
    server.registerTool(
      "message_fixer",
      {
        title: "Message the fixer",
        description:
          "Types a message into the issue's fixer session (or resumes its ended one with it): answer a blocked fixer's question, or ask for more. The issue goes back to fixing and is verified again after its next DONE. Refused while the verifier judges the work.",
        inputSchema: {
          issue: issueNumber.describe("Issue number"),
          message: z.string().min(1).describe("What to tell the fixer, in plain words"),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async ({ issue, message }) => act("message", (io) => messageFixers(repo, [issue], message, io)),
    ),
  );

  acting.push(
    server.registerTool(
      "verify_again",
      {
        title: "Verify again",
        description:
          "Starts a fresh verifier on the issue's branch (after a fix outside the normal loop, or a verifier that stopped without a verdict). Refused while a session works on the branch.",
        inputSchema: { issue: issueNumber.describe("Issue number") },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async ({ issue }) => act("verify", (io) => reverifyIssues(repo, [issue], io)),
    ),
  );

  acting.push(
    server.registerTool(
      "approve_plan",
      {
        title: "Approve a plan",
        description:
          "Approves a finished investigation (an issue started with the `investigate` skill whose status is `fixed`; work_status shows `planReady: true`). Its report becomes the plan, and a fixer starts with it. Read the report with issue_details first, and call this only when the user approved the plan. Refused for anything that is not a finished investigation.",
        inputSchema: { issue: issueNumber.describe("Issue number") },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async ({ issue }) => act("approve", (io) => approvePlans(repo, [issue], io)),
    ),
  );

  acting.push(
    server.registerTool(
      "reject_plan",
      {
        title: "Send a plan back",
        description:
          "Sends a finished investigation back to its session with what is wrong with the plan. It looks again without changing code and writes a new report; the issue is `planReady` again when it is done.",
        inputSchema: {
          issue: issueNumber.describe("Issue number"),
          note: z.string().min(1).describe("What is wrong with the plan, in plain words"),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async ({ issue, note }) => act("reject", (io) => rejectPlans(repo, [issue], note, io)),
    ),
  );

  acting.push(
    server.registerTool(
      "release_issue",
      {
        title: "Release a parked issue",
        description:
          "Lets a parked issue go on. An issue parks when it stops on a failure (out of rounds, no verdict, a lost session, a failed setup, over its cost budget, its PR sent back too often) and nothing retries by itself. Releasing does again what stopped it, once: one more fixer round, a fresh verifier, the session resumed, setup again, another budget's worth. Refused when the issue is not parked, or when its fixer is waiting for an answer (use message_fixer). work_status shows `parked` and `cost` per issue.",
        inputSchema: { issue: issueNumber.describe("Issue number") },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async ({ issue }) => act("release", (io) => releaseIssues(repo, [issue], io)),
    ),
  );

  acting.push(
    server.registerTool(
      "settle_issue",
      {
        title: "Settle an issue",
        description:
          "Done with an issue: closes its sessions and hides it from the active list (work_status with all: true still shows it). Its worktree and local branch are removed only when it holds no uncommitted or untracked files and either has no commits or its PR is merged; otherwise the worktree stays and the result says why. GitHub is untouched.",
        inputSchema: { issue: issueNumber.describe("Issue number") },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ issue }) => act("settle", (io) => settleIssues(repo, [issue], false, io)),
    ),
  );

  acting.push(
    server.registerTool(
      "open_pr",
      {
        title: "Open a PR",
        description:
          "Pushes the issue's branch and opens its pull request (a draft unless the verifier passed it). Acts on GitHub as the user: only when they asked for it.",
        inputSchema: { issue: issueNumber.describe("Issue number") },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      },
      async ({ issue }) => act("pr", (io) => openPrs(repo, [issue], io)),
    ),
  );

  acting.push(
    server.registerTool(
      "push_to_pr",
      {
        title: "Push to the PR",
        description:
          "Pushes the issue's new commits to its open PR — refused while a session is still changing the branch. Acts on GitHub as the user: only when they asked for it.",
        inputSchema: { issue: issueNumber.describe("Issue number") },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      },
      async ({ issue }) => act("push", (io) => pushIssues(repo, [issue], io)),
    ),
  );

  acting.push(
    server.registerTool(
      "review_pr",
      {
        title: "AI review of a PR",
        description:
          "Starts an AI review of the PR's current head with the pr-review skill, in its own session. Reads only: nothing is posted to GitHub. The verdict shows in list_prs when it is done (minutes).",
        inputSchema: { pr: prNumber.describe("PR number") },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      },
      async ({ pr }) => act("pr-review", (io) => reviewPrs(repo, [pr], io)),
    ),
  );

  acting.push(
    server.registerTool(
      "cancel_pr_review",
      {
        title: "Cancel a PR's AI review",
        description:
          "Stops the PR's running AI review: its session closes and it frees its slot. Nothing on GitHub changes; review_pr runs it again.",
        inputSchema: { pr: prNumber.describe("PR number") },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async ({ pr }) => act("pr-review-cancel", (io) => cancelPrReviews(repo, [pr], io)),
    ),
  );

  acting.push(
    server.registerTool(
      "send_back",
      {
        title: "Send a PR back to its fixer",
        description:
          "Sends the PR's problems (AI review findings, conflicts, failing CI, a refused merge) back to the issue's fixer session, which fixes and commits; the verifier checks again. Nothing is pushed.",
        inputSchema: { pr: prNumber.describe("PR number") },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async ({ pr }) => act("send-back", (io) => sendBackPrs(repo, [pr], io)),
    ),
  );

  acting.push(
    server.registerTool(
      "merge_pr",
      {
        title: "Merge a PR",
        description:
          "Approves the PR as the user (unless it is theirs) and merges it, or turns on auto-merge while checks run. Refused unless a finished AI review of its current head says MERGE, or when it conflicts. Never bypasses branch protection. Call only when the user asked to merge this PR.",
        inputSchema: { pr: prNumber.describe("PR number") },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      },
      async ({ pr }) => act("merge", (io) => mergePrs(repo, [pr], io)),
    ),
  );

  if (readOnly) for (const tool of acting) tool.remove();
  return server;
};

/** Serves MCP on stdio and keeps the automation going until the client hangs up. */
export const runMcpServer = async (repo: RepoContext): Promise<void> => {
  const server = createMcpServer(repo);
  await server.connect(new StdioServerTransport());
  // Inside a session: look only. The session must not compete for the automation lock either.
  if (insideSession()) {
    await new Promise<void>((resolve) => {
      server.server.onclose = () => resolve();
      process.stdin.on("end", () => resolve());
    });
    return;
  }
  let lastPr = 0;
  const tick = async (): Promise<void> => {
    await syncSessions(repo).catch(() => {});
    if (Date.now() - lastPr > 30_000) {
      lastPr = Date.now();
      await refreshPullRequests(repo).catch(() => {});
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), 2000);
  await new Promise<void>((resolve) => {
    server.server.onclose = () => resolve();
    process.stdin.on("end", () => resolve());
  });
  clearInterval(timer);
};
