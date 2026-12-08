import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelPrice } from "./usage";

/** Per-repo settings: ~/.issue-runner/repos/<owner>/<name>/config.json */
export type RepoConfig = {
  /** Branch new issue worktrees start from. Defaults to the GitHub default branch. */
  baseBranch?: string;
  /** Files copied from the main checkout into a new worktree (gitignored ones like `.env`). */
  copyFiles?: string[];
  /** Shell commands run in a new worktree before a code-changing session starts (e.g. `bun install`). */
  setup?: string[];
  /** Commands the verifier must run and report on (type check, lint, guards). */
  checks?: string[];
  /** The `claude` to run: a path to the binary or to a wrapper script. Defaults to `claude` on PATH. */
  claudeCommand?: string;
  /** Extra arguments for every `claude` session. */
  claudeArgs?: string[];
  /** Fixer sessions working at once; more wait as queued. */
  maxSessions?: number;
  /** Fix → verify rounds before an issue is marked failed. */
  maxRounds?: number;
  /**
   * Estimated dollars (API list prices) one issue may use across its sessions.
   * Reaching it stops the sessions and parks the issue. No limit when left out.
   */
  maxCost?: number;
  /** Dollars per million tokens by model id prefix, over the built-in table (src/usage.ts). */
  prices?: Record<string, ModelPrice>;
  /**
   * `true`: the automation sends a PR's problems (failing CI, AI review
   * findings, conflicts) back to its fixer by itself, up to `maxRounds` times.
   */
  autoSendBack?: boolean;
  /** `true`: once a sent-back issue is verified again, its new commits are pushed to its open PR. */
  autoPush?: boolean;
  /** Open issues carrying this label are started by the automation, within `maxSessions`. Nothing is written to GitHub. */
  startLabel?: string;
  /** Label name → skill, for issues started by `startLabel` (e.g. `{ "plan-first": "investigate" }`). Default `fix`. */
  labelSkills?: Record<string, string>;
  /**
   * `true` closes tmux windows that have nothing left to do: a verifier's once
   * its verdict is read, a fixer's once its PR is open. The sessions stay
   * resumable. Off by default: windows stay until the issue is settled.
   */
  closeWindows?: boolean;
  /** Tell you when something needs you or finishes (macOS): a sound, a notification banner, or both. Off by default. */
  notify?: "sound" | "banner" | "both";
  /** Blind PR review (src/review): `false` turns it off; `model` picks its Claude model. */
  review?: false | { model?: string };
  /** Turkish explanations (src/explain): `false` turns them off; `model` picks the Claude model (default sonnet). */
  explain?: false | { model?: string };
  /** How `m` merges on the PRs tab: "merge" (default), "squash" or "rebase". */
  prMergeMethod?: "merge" | "squash" | "rebase";
  /** `issues find` (src/finder): what a run looks for and how much it may leave and use. */
  finder?: {
    /** Lenses a run uses when none are named: bugs, checks, tests, todos, docs. Default bugs and checks. */
    lenses?: string[];
    /** Drafts one run may leave, the most severe first. Default 5. */
    maxDrafts?: number;
    /** Drafts that may wait for you before a new run is refused. Default 10. */
    maxPending?: number;
    /** Estimated dollars one run may use; over it the run stops and keeps what it has. No limit when left out. */
    maxCost?: number;
    /** `false`: no sceptic session; the finder's findings become drafts unchecked. */
    check?: boolean;
    /** Hours between runs the automation starts by itself. Off when left out. */
    every?: number;
    /** Labels put on an issue opened from a draft. They must exist on the repo. */
    labels?: string[];
  };
  /**
   * `true` merges your own PRs with `gh pr merge --admin` once its checks have
   * finished, so a maintainer isn't stuck on "needs an approval from someone
   * else". Off by default; the AI review gate and the conflict check still apply.
   */
  adminMerge?: boolean;
};

/** Sessions run unattended, so by default they don't stop to ask for tool permissions. */
export const DEFAULT_CLAUDE_ARGS = ["--dangerously-skip-permissions"];

/** The `claude` every session runs: $ISSUE_RUNNER_CLAUDE (tests, a fake), then config `claudeCommand`, then PATH. */
export const claudeCommand = (config: RepoConfig): string =>
  process.env.ISSUE_RUNNER_CLAUDE ?? config.claudeCommand ?? Bun.which("claude") ?? "claude";

/** Arguments for an interactive session: config `claudeArgs`, else the unattended default. */
export const claudeArgs = (config: RepoConfig): string[] => config.claudeArgs ?? DEFAULT_CLAUDE_ARGS;
export const DEFAULT_MAX_SESSIONS = 3;
export const DEFAULT_MAX_ROUNDS = 2;
/** The most fixers the dashboard lets you raise `maxSessions` to. */
export const MAX_SESSIONS_LIMIT = 12;

export const readRepoConfig = (home: string): RepoConfig => {
  const file = join(home, "config.json");
  if (!existsSync(file)) return {};
  return JSON.parse(readFileSync(file, "utf8")) as RepoConfig;
};

/** Merges `patch` into config.json, keeping everything else in it as it was. */
export const writeRepoConfig = (home: string, patch: Partial<RepoConfig>): void => {
  const file = join(home, "config.json");
  const next = { ...readRepoConfig(home), ...patch };
  writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
};

/** How many fixers may work at once. Read from disk each time, so a change applies without a restart. */
export const maxSessionsOf = (home: string): number => readRepoConfig(home).maxSessions ?? DEFAULT_MAX_SESSIONS;
