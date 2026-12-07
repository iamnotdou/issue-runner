import type { GithubIssue } from "../github";
import { issueBlock } from "../prompts";

export type ReviewPaths = {
  diff: string;
  blind: string;
  issue: string;
  review: string;
  verdict: string;
};

type BlindPromptParams = {
  paths: ReviewPaths;
  base: string;
  checks: string;
  mergeable: string;
  appliesCleanly: boolean;
};

/**
 * Phase 1. The reviewer gets a pull request with nothing about why it exists:
 * no issue, no PR title or description, no commit messages, no branch name.
 */
export const buildBlindPrompt = ({ paths, base, checks, mergeable, appliesCleanly }: BlindPromptParams): string =>
  [
    "You are reviewing a pull request BLIND. You are told nothing about why it was written, on purpose: judge it from the code alone.",
    "",
    `The change is applied as uncommitted edits in this checkout, on top of the current \`${base}\`. \`git diff\` shows it; the same diff is in ${paths.diff}.`,
    appliesCleanly
      ? `It applies cleanly on the current \`${base}\`.`
      : `It does NOT apply cleanly on the current \`${base}\`, so it is shown on top of the commit it was branched from instead. Treat the conflict as a merge blocker in your review.`,
    "",
    "What GitHub reports for it:",
    `- Mergeable: ${mergeable}`,
    `- CI checks:\n${checks}`,
    "",
    "Rules:",
    "- Do not run `gh`, do not open GitHub, and do not look for the pull request, an issue, or the commit history behind this change. Do not try to find out why it was written.",
    "- Do not change, commit or push anything. Do not install dependencies or run builds or test suites: CI results are above. Reading code is enough.",
    "- Read the repo's CLAUDE.md / AGENTS.md for its conventions.",
    "",
    `Write ${paths.blind} (markdown) with exactly these sections, in this order:`,
    "1. `## What this change does`: the intent you infer from the code alone. Name the user-visible behaviour it changes, in a few sentences. Commit to an answer.",
    "2. `## Merge readiness`: bugs, risky spots, missing or weak tests, convention breaks, CI and conflicts. Each with file:line and why it matters.",
    "3. `## Blind verdict`: `READY` or `NOT READY: <main reason>`.",
    "",
    "When the file is written, stop and wait. You will be sent the next step.",
  ].join("\n");

/** Phase 2: only now the reviewer sees the issue, and compares. */
export const compareMessage = (paths: ReviewPaths): string =>
  [
    `Phase 2. The issue this pull request was written for is in ${paths.issue}. Read it now.`,
    `Keep your blind review in ${paths.blind} as it is: do not edit it. Compare it with the issue and write ${paths.review} (markdown) with:`,
    "`## Intent match` (did what you inferred match what the issue asks? where not, say how),",
    "`## Coverage` (each thing the issue asks for: done, partly, or missing, with file:line),",
    "`## Out of scope` (changes the issue did not ask for),",
    "`## Verdict` (one paragraph).",
    `Then write exactly one line to ${paths.verdict}: \`READY\`, \`CHANGES: <main thing to fix>\`, or \`WRONG TARGET: <how the PR misses the issue>\`.`,
    "Still no code changes, no gh, no GitHub comments.",
  ].join(" ");

export const issueDocument = (issue: GithubIssue): string => `${issueBlock(issue)}\n`;
