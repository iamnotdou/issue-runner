#!/usr/bin/env bun
// issue-runner: one Claude Code fixer session per GitHub issue, then a fresh
// verifier session. Repo-aware: everything is scoped to the git repo of the
// directory you run it in (or -C <path>).
import { createInterface } from "node:readline/promises";
import { issueCost } from "./cost";
import type { ActivityEvent } from "./events";
import { eventsAfter, parseSince, readEvents } from "./events";
import type { ActionResultJson } from "./json";
import { actionReport, eventJson, issueListJson, printJson, prListJson } from "./json";
import { syncSessions } from "./launch";
import { refreshPullRequests } from "./lifecycle";
import { automationOwner } from "./lock";
import type { OperationIo } from "./operations";
import {
  addIssues,
  approvePlans,
  blindReviewIssues,
  cancelPrReviews,
  discardIssues,
  mergePrs,
  openPrs,
  pullRequests,
  pushIssues,
  rejectPlans,
  releaseIssues,
  reverifyIssues,
  reviewPrs,
  sendBackPrs,
  settleIssues,
  startIssues,
  trackedIssues,
  untrackIssues,
} from "./operations";
import { PARK_LABEL } from "./park";
import type { RepoContext } from "./repo";
import { resolveRepo } from "./repo";
import { getReview, reviewWindowName } from "./review/review";
import { Refused } from "./rules";
import { listSkills } from "./skills";
import type { TrackedIssue } from "./state";
import { getIssue, readState } from "./state";
import { verifierWindowName, windowName, windowTarget } from "./tmux";
import { shortTokens, shortUsd, totalTokens } from "./usage";

// With --json, action commands collect what they did and print one report at the end
// (src/json.ts); without it, each result is a line on stdout.
let jsonMode = false;
const results: ActionResultJson[] = [];

/** How the CLI asks (y/N in the terminal, or --yes) and prints what operations did. */
const cliIo = (args: string[]): OperationIo => ({
  ask: async (question) => args.includes("--yes") || (await confirm(question)),
  say: (r) => {
    if (jsonMode) results.push(r);
    else console.log(r.message);
  },
  warn: (message) => console.warn(message),
});

const parseNumbers = (args: string[]): number[] => {
  const plain = args.filter((a) => !a.startsWith("--"));
  const numbers = plain.map((a) => Number(a.replace(/^#/, "")));
  const bad = plain.filter((_, i) => !Number.isInteger(numbers[i]) || (numbers[i] ?? 0) <= 0);
  if (bad.length > 0) throw new Error(`not issue numbers: ${bad.join(", ")}`);
  if (numbers.length === 0) throw new Error("give at least one issue number");
  return numbers;
};

const flagValue = (args: string[], flag: string): string | undefined => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

const withoutFlag = (args: string[], flag: string): string[] => {
  const i = args.indexOf(flag);
  return i >= 0 ? args.filter((_, j) => j !== i && j !== i + 1) : args;
};

/** Asks y/N. Without a terminal to ask in it refuses (exit 1) instead of quietly skipping: pass --yes. */
const confirm = async (question: string): Promise<boolean> => {
  if (!process.stdin.isTTY) {
    throw new Refused({ code: "needs-yes", reason: `${question} — no terminal to ask in; pass --yes to go ahead` });
  }
  // With --json, stdout carries only the JSON: the question goes to stderr.
  const rl = createInterface({ input: process.stdin, output: jsonMode ? process.stderr : process.stdout });
  const answer = await rl.question(`${question} [y/N] `);
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
};

const skillsCmd = (repo: RepoContext): void => {
  for (const s of listSkills(repo))
    console.log(`${s.name.padEnd(32)} ${s.source.padEnd(9)} ${s.description.slice(0, 80)}`);
};

/** `$1.20 340k`: estimated dollars and tokens so far; `-` before any session wrote a transcript. */
const costLabel = (repo: RepoContext, t: TrackedIssue): string => {
  const { total } = issueCost(repo, t);
  const tokens = totalTokens(total.tokens);
  return tokens === 0 ? "-" : `${shortUsd(total.usd)}${total.unpriced.length > 0 ? "+" : ""} ${shortTokens(tokens)}`;
};

const prLabel = (t: TrackedIssue): string => {
  if (!t.pr) return "-";
  const state = t.pr.state === "OPEN" ? (t.pr.isDraft ? "draft" : "open") : t.pr.state.toLowerCase();
  const checks = t.pr.state === "OPEN" && t.pr.checks !== "none" ? ` ${t.pr.checks}` : "";
  return `#${t.pr.number} ${state}${checks}`;
};

const ls = (repo: RepoContext, args: string[]): void => {
  const all = args.includes("--all");
  const issues = trackedIssues(repo, all);
  if (args.includes("--json")) {
    printJson(issueListJson(repo, issues));
    return;
  }
  console.log(`${repo.slug}  (${repo.root}, base ${repo.defaultBranch})\n`);
  if (issues.length === 0) {
    console.log(all ? 'nothing tracked — "issues add <n…>"' : "nothing active — `issues ls --all` includes settled");
    return;
  }
  const rows = issues.map((i) => [
    `#${i.number}`,
    i.pendingSkill && i.status === "queued" ? "waiting" : i.status,
    i.skill ?? i.pendingSkill ?? "-",
    i.verdict ?? "-",
    prLabel(i),
    costLabel(repo, i),
    [i.parked ? `parked: ${PARK_LABEL[i.parked.code]}` : "", i.settledAt ? "settled" : ""].filter(Boolean).join(" "),
    i.title.length > 60 ? `${i.title.slice(0, 57)}...` : i.title,
  ]);
  const header = ["ISSUE", "STATUS", "SKILL", "VERIFY", "PR", "COST", "", "TITLE"];
  const widths = header.map((h, c) => Math.max(h.length, ...rows.map((r) => (r[c] ?? "").length)));
  for (const row of [header, ...rows]) {
    console.log(
      row
        .map((cell, c) => cell.padEnd(widths[c] ?? 0))
        .join("  ")
        .trimEnd(),
    );
  }
};

/** Open PRs (with --all, recently merged too): AI review, whether `merge` would go ahead, what `send-back` would send. */
const prs = async (repo: RepoContext, args: string[]): Promise<void> => {
  const rows = await pullRequests(repo, args.includes("--all"));
  if (args.includes("--json")) {
    printJson(prListJson(repo, rows));
    return;
  }
  if (rows.length === 0) {
    console.log("no open PRs");
    return;
  }
  for (const p of rows) {
    const review = p.review
      ? `${p.review.verdict ?? p.review.phase}${p.review.outdated ? " (outdated)" : ""}`
      : "no review";
    const next = p.mergeBlocked
      ? `not mergeable: ${p.mergeBlocked.reason}`
      : p.state === "open"
        ? "may merge — issues merge"
        : p.state;
    const back = p.sendBack.length > 0 && p.issue ? ` · send-back: ${p.sendBack.join(", ")}` : "";
    console.log(
      `#${p.number}  ${p.issue ? `issue #${p.issue}` : "-"}  ${p.checks}  ${review}  · ${next}${back}  ${p.title}`,
    );
  }
};

/**
 * The activity log, oldest first: the last 20 events, everything since --since, or everything
 * after the event --after names (a reader resuming where it stopped). --follow keeps printing new
 * ones as they happen; --json makes each line one JSON event.
 */
const events = async (repo: RepoContext, args: string[]): Promise<void> => {
  const sinceArg = flagValue(args, "--since");
  const since = sinceArg === undefined ? null : parseSince(sinceArg);
  if (sinceArg !== undefined && !since) throw new Error(`--since: not a time or a span like 15m, 2h, 3d: ${sinceArg}`);
  const print = (e: ActivityEvent): void => {
    if (args.includes("--json")) {
      process.stdout.write(`${JSON.stringify(eventJson(repo, e))}\n`);
      return;
    }
    const where = [e.issue ? `#${e.issue}` : "", e.pr ? `PR #${e.pr}` : ""].filter(Boolean).join(" ");
    console.log(
      `${new Date(e.at).toLocaleString()}  ${e.kind.padEnd(14)} ${where.padEnd(16)} ${e.text}${e.approx ? " ≈" : ""}`,
    );
  };
  const after = flagValue(args, "--after");
  const seen = new Set<string>();
  const past = readEvents(repo).reverse();
  const from = after !== undefined ? eventsAfter(past, after) : past;
  for (const e of since ? from.filter((x) => x.at >= since) : after !== undefined ? from : from.slice(-20)) print(e);
  for (const e of past) seen.add(e.id);
  if (!args.includes("--follow")) return;
  for (;;) {
    await Bun.sleep(1000);
    for (const e of readEvents(repo).reverse()) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      print(e);
    }
  }
};

const attach = async (repo: RepoContext, args: string[]): Promise<void> => {
  const [n] = parseNumbers(args);
  if (n === undefined) return;
  getIssue(repo, n);
  const review = args.includes("--review") ? getReview(repo, n) : null;
  if (args.includes("--review") && !review) throw new Error(`#${n} has no blind review — issues review ${n}`);
  const name = review
    ? reviewWindowName(review.id)
    : args.includes("--verifier")
      ? verifierWindowName(n)
      : windowName(n);
  const target = windowTarget(repo.tmuxSession, name);
  const cmd = process.env.TMUX ? ["tmux", "switch-client", "-t", target] : ["tmux", "attach-session", "-t", target];
  process.exitCode = await Bun.spawn(cmd, { stdio: ["inherit", "inherit", "inherit"] }).exited;
};

/** Headless automation: what the dashboard does in the background, without the UI. */
const watch = async (repo: RepoContext): Promise<void> => {
  console.log(`watching ${repo.slug} — ctrl-c stops (sessions keep running)`);
  const owner = automationOwner(repo);
  if (owner && owner.pid !== process.pid) {
    console.log(`pid ${owner.pid} runs the automation already; this one shows changes and takes over when it stops`);
  }
  if (repo.config.startLabel) {
    console.log(
      owner && owner.pid !== process.pid
        ? `label "${repo.config.startLabel}": not used while pid ${owner.pid} runs the automation — it starts issues only by its own config`
        : `starting open issues labelled "${repo.config.startLabel}"`,
    );
  }
  const seen = new Map<number, string>();
  let lastPr = 0;
  for (;;) {
    await syncSessions(repo).catch((e: unknown) => console.error(e instanceof Error ? e.message : e));
    if (Date.now() - lastPr > 30_000) {
      lastPr = Date.now();
      await refreshPullRequests(repo).catch(() => {});
    }
    for (const i of Object.values(readState(repo).issues)) {
      const line = `${i.status}${i.verdict ? ` ${i.verdict}` : ""}${i.pr ? ` ${prLabel(i)}` : ""}${i.settledAt ? " settled" : ""}`;
      if (seen.get(i.number) !== line) {
        if (seen.has(i.number)) {
          console.log(`${new Date().toLocaleTimeString()}  #${i.number}  ${line}${i.note ? ` — ${i.note}` : ""}`);
        }
        seen.set(i.number, line);
      }
    }
    await Bun.sleep(2000);
  }
};

const where = (repo: RepoContext): void => {
  console.log(
    [
      `repo       ${repo.slug}`,
      `checkout   ${repo.root}`,
      `base       ${repo.defaultBranch}`,
      `state      ${repo.stateFile}`,
      `worktrees  ${repo.worktreesDir}`,
      `tmux       ${repo.tmuxSession}`,
      `copy       ${(repo.config.copyFiles ?? []).join(", ") || "-"}`,
      `setup      ${(repo.config.setup ?? []).join(" && ") || "-"}`,
      `checks     ${(repo.config.checks ?? []).join(" · ") || "-"}`,
    ].join("\n"),
  );
};

const USAGE = `usage: issues [-C <path>] <command>
  (none)                    open the dashboard
  --json                    on any action command: one versioned JSON report on stdout
  start <n…> [--skill s]    start (or resume) a Claude session per issue (default skill: fix)
  attach <n> [--verifier|--review]  jump into an issue's session (ctrl-b d to leave)
  pr <n…> [--yes]           push the branch and open a PR (draft unless verified)
  push <n…> [--yes]         push an issue's new commits to its open PR
  pr-review <pr…>           AI review of a PR with the pr-review skill (reads only)
  pr-review-cancel <pr…>    stop a PR's running AI review and close its session
  send-back <pr…> [--yes]   send a PR's problems (review, conflicts, CI) back to its fixer
  merge <pr…> [--yes]       approve and merge a PR its AI review cleared
  verify <n…>               run the verifier again
  release <n…>              let a parked issue go on: does again what stopped it, once
  approve <n…>              approve a finished investigation: a fixer starts with its report as the plan
  reject <n> <what's wrong> send a finished investigation back to be looked into again
  review <n…>               blind review of the open PR, then compare with the issue (optional)
  settle <n…>               hide finished issues (kept; worktree removed once merged)
  unsettle <n…>             bring settled issues back
  discard <n…> [--yes]      stop sessions, delete worktree + local branch, stop tracking
  ls [--all] [--json]       list tracked issues (--all includes settled; --json: versioned JSON on stdout)
  events [--since t | --after id] [--follow] [--json]  the activity log (--json: one event per line)
  prs [--all] [--json]      open PRs: AI review, whether merge would go ahead, what send-back would send
  watch [--label <name>]    run the automation without the dashboard; --label also starts open issues carrying it
  mcp                       serve issue-runner to Claude Code (MCP on stdio)
  add <n…> / rm <n…>        track / untrack without starting
  skills                    list the skills a session can start with
  where                     show the repo, its config and where state lives

Runs against the git repo of the current directory, or -C <path>.`;

const main = async (): Promise<void> => {
  const argv = process.argv.slice(2);
  let cwd = process.cwd();
  if (argv[0] === "-C") {
    if (!argv[1]) throw new Error("-C needs a path");
    cwd = argv[1];
    argv.splice(0, 2);
  }
  const [command, ...args] = argv;
  jsonMode = args.includes("--json");
  if (command === "help" || command === "-h" || command === "--help") {
    console.log(USAGE);
    return;
  }
  const repo = resolveRepo(cwd);
  await run(repo, command, args);
  if (jsonMode && command && ACTIONS.has(command)) printJson(actionReport(command, results));
};

/** Commands that print an action report with --json. */
const ACTIONS = new Set([
  "add",
  "start",
  "pr",
  "push",
  "pr-review",
  "pr-review-cancel",
  "send-back",
  "merge",
  "verify",
  "release",
  "approve",
  "reject",
  "review",
  "settle",
  "unsettle",
  "discard",
  "rm",
]);

const run = async (repo: RepoContext, command: string | undefined, args: string[]): Promise<void> => {
  const io = cliIo(args);
  switch (command) {
    case undefined:
      if (process.stdout.isTTY) {
        const { runTui } = await import("./tui/app");
        return runTui(repo);
      }
      return ls(repo, []);
    case "start":
      return startIssues(repo, parseNumbers(withoutFlag(args, "--skill")), flagValue(args, "--skill") ?? "fix", io);
    case "attach":
      return attach(repo, args);
    case "pr":
      return openPrs(repo, parseNumbers(args), io);
    case "push":
      return pushIssues(repo, parseNumbers(args), io);
    case "pr-review":
      return reviewPrs(repo, parseNumbers(args), io);
    case "pr-review-cancel":
      return cancelPrReviews(repo, parseNumbers(args), io);
    case "send-back":
      return sendBackPrs(repo, parseNumbers(args), io);
    case "merge":
      return mergePrs(repo, parseNumbers(args), io);
    case "verify":
      return reverifyIssues(repo, parseNumbers(args), io);
    case "release":
      return releaseIssues(repo, parseNumbers(args), io);
    case "approve":
      return approvePlans(repo, parseNumbers(args), io);
    case "reject": {
      // `reject <n> <what is wrong…>`: the first word is the issue, the rest is the note, word for word
      // (a note may well mention flags); only the CLI's own two flags are taken out.
      const [first, ...rest] = args.filter((a) => a !== "--json" && a !== "--yes");
      return rejectPlans(repo, parseNumbers(first ? [first] : []), rest.join(" "), io);
    }
    case "review":
      return blindReviewIssues(repo, parseNumbers(args), io);
    case "settle":
      return settleIssues(repo, parseNumbers(args), false, io);
    case "unsettle":
      return settleIssues(repo, parseNumbers(args), true, io);
    case "discard":
      return discardIssues(repo, parseNumbers(args), io);
    case "ls":
      return ls(repo, args);
    case "prs":
      return prs(repo, args);
    case "events":
      return events(repo, args);
    case "watch": {
      const label = flagValue(args, "--label");
      if (args.includes("--label") && !label) throw new Error("--label needs a label name");
      // For this run only: config.json is left as it is.
      if (label) repo.config.startLabel = label;
      return watch(repo);
    }
    case "mcp": {
      const { runMcpServer } = await import("./mcp");
      return runMcpServer(repo);
    }
    case "add":
      return addIssues(repo, parseNumbers(args), io);
    case "rm":
      return untrackIssues(repo, parseNumbers(args), io);
    case "skills":
      return skillsCmd(repo);
    case "where":
      return where(repo);
    default:
      console.log(USAGE);
      process.exitCode = 1;
  }
};

// Exit codes: 0 done, 1 failed, 2 refused by a rule (src/rules.ts) — the reason is on stderr.
main().catch((error: unknown) => {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(reason);
  process.exitCode = error instanceof Refused ? 2 : 1;
  const command = process.argv.slice(2).find((a, i, all) => a !== "-C" && all[i - 1] !== "-C");
  if (jsonMode && command) {
    printJson(actionReport(command, results, { code: error instanceof Refused ? error.code : null, reason }));
  }
});
