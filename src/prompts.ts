import type { GithubIssue } from "./github";
import type { RepoContext } from "./repo";
import type { Skill } from "./skills";
import type { TrackedIssue } from "./state";

type BuildPromptParams = {
  repo: RepoContext;
  issue: GithubIssue;
  skill: Skill;
  branch: string;
  /** An investigation of this issue the user approved (src/launch.ts `approvePlan`). */
  planFile?: string;
};

export const issueBlock = (issue: GithubIssue): string => {
  const labels = issue.labels.map((l) => l.name).join(", ") || "none";
  const comments = issue.comments.map((c) => `--- comment by @${c.author.login} ---\n${c.body.trim()}`).join("\n\n");
  return [
    `<issue number="${issue.number}" url="${issue.url}">`,
    `Title: ${issue.title}`,
    `Labels: ${labels}`,
    "",
    issue.body.trim() || "(no description)",
    comments ? `\n${comments}` : "",
    "</issue>",
  ].join("\n");
};

const FINISH = `When you are finished:
1. Write a short report to the file at $ISSUE_RUNNER_REPORT (markdown): what you found, what you changed and why, how you verified it, and manual test steps for a human.
2. Then write exactly \`DONE\` to the file at $ISSUE_RUNNER_STATUS.
If you cannot finish — the issue is unclear, needs a decision, or you are stuck — write the report anyway, then write \`BLOCKED: <one-line reason>\` to $ISSUE_RUNNER_STATUS and stop.
Do not push, do not open a pull request, and do not comment on GitHub: the user does those after review.`;

const TASKS: Record<string, string> = {
  fix: `Your task is to fix this issue.
1. Read the repo's CLAUDE.md / AGENTS.md and follow its conventions.
2. Locate or reproduce the problem and confirm the root cause before editing.
3. Make the smallest change that fixes the root cause. Stay inside the issue's scope; note unrelated problems in the report instead of fixing them.
4. Where practical, add or update a test that fails without the fix. Run the relevant tests and type checks.
5. Commit your work on this branch with a message that references #{n}.`,
  investigate: `Your task is to investigate this issue — do NOT change code or commit.
1. Read the repo's CLAUDE.md / AGENTS.md for context.
2. Trace the problem to its root cause, with file:line references.
3. Propose a fix (approach, files involved, risks) and how to test it.`,
};

type BuildVerifierPromptParams = {
  repo: RepoContext;
  issue: GithubIssue;
  tracked: TrackedIssue;
  reportFile: string;
};

/** A fresh session that judges the fixer's work from the issue and the diff alone. */
export const buildVerifierPrompt = ({ repo, issue, tracked, reportFile }: BuildVerifierPromptParams): string => {
  const checks = repo.config.checks ?? [];
  const checkList =
    checks.length > 0
      ? checks.map((c) => `   - \`${c}\``).join("\n")
      : "   - the repo's type check, linter and the tests covering the changed code (see package.json / CLAUDE.md)";
  return [
    `You are the VERIFIER for GitHub issue #${issue.number} of ${repo.slug}. Another session (the fixer) worked on it in this worktree, on branch \`${tracked.branch}\`, based on \`origin/${repo.defaultBranch}\`. You did not write this code: judge it independently and skeptically.`,
    "",
    issueBlock(issue),
    "",
    `The fixer's own report is at ${reportFile} — read it, but do not take its claims on trust.`,
    "",
    "Do this:",
    `1. Review the change: \`git log origin/${repo.defaultBranch}..HEAD\` and \`git diff origin/${repo.defaultBranch}...HEAD\`. Read the repo's CLAUDE.md / AGENTS.md conventions.`,
    "2. Decide whether the change actually fixes the issue at its root cause, stays in scope, and follows the conventions.",
    "3. Run these checks and record each result:",
    checkList,
    ...(checks.length > 0
      ? [
          "   These checks were also run on the base commit before you started. The results are in the file at $ISSUE_RUNNER_BASELINE: one line per check, `pass` or `fail`, a tab, the command; each check's output is beside it as `check-<n>.log`. A check that failed on the base was already broken before this change: compare its output there with yours, and count only what this change adds — new errors, or errors in the lines it touched. List failures that were there before under their own heading in your findings; they are not a reason to FAIL. If the variable is empty or the file is missing, the base could not be checked: say so in your findings and judge each failure by whether the diff could have caused it.",
        ]
      : []),
    "4. Run the tests that cover the changed code, and try to break the fix: edge cases, the original reproduction, regressions nearby.",
    "5. Do NOT change, commit or push code. You only judge.",
    "",
    "When you are finished:",
    "1. Write your findings to the file at $ISSUE_RUNNER_VERIFY_REPORT (markdown): verdict, each check's result, problems found (file:line, why it matters, what to do), and anything you could not verify.",
    "2. Then write exactly one line to the file at $ISSUE_RUNNER_VERDICT: `PASS` if the fix is correct and every check passes or fails only the way it already did on the base, otherwise `FAIL: <one-line summary of the main problem>`.",
    "Do not comment on GitHub.",
  ].join("\n");
};

/** What the fixer is told when the verifier fails its work (sent as one line). */
export const feedbackMessage = (verifyReportFile: string, round: number): string =>
  `The verifier reviewed your work and FAILED it (round ${round}). Read its findings in ${verifyReportFile}, fix every problem it lists (or explain in your report why one is wrong), commit, update your report at $ISSUE_RUNNER_REPORT, then write DONE to $ISSUE_RUNNER_STATUS again.`;

export const interruptedMessage =
  "Your session was interrupted (the computer restarted or tmux stopped) and issue-runner resumed it. Check `git status` and what you had done so far, finish the task, update your report at $ISSUE_RUNNER_REPORT, then write the status line to $ISSUE_RUNNER_STATUS as before.";

export const budgetRaisedMessage =
  "Your session was stopped because this issue reached its cost budget, and the user has now allowed more. Check `git status` and what you had done so far, finish the task without repeating work, update your report at $ISSUE_RUNNER_REPORT, then write the status line to $ISSUE_RUNNER_STATUS as before.";

export const planRejectedMessage = (note: string): string => {
  // One line, ending in a full stop, so the next sentence does not run into it.
  const said = note
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!?]*$/, ".");
  return `The user read your report and did not approve the plan: ${said} Look into it again with that in mind (still no code changes), rewrite the report at $ISSUE_RUNNER_REPORT, then write DONE to $ISSUE_RUNNER_STATUS again.`;
};

export const buildPrompt = ({ repo, issue, skill, branch, planFile }: BuildPromptParams): string => {
  const task =
    TASKS[skill.name] ??
    `Use the \`${skill.name}\` skill to work on this issue. Commit any code changes on this branch with a message that references #{n}.`;
  return [
    `You are working on GitHub issue #${issue.number} of ${repo.slug}, in a dedicated git worktree on branch \`${branch}\` (based on \`${repo.defaultBranch}\`). Other issues are being handled in other worktrees; only touch this one.`,
    "",
    issueBlock(issue),
    "",
    task.replaceAll("{n}", String(issue.number)),
    ...(planFile
      ? [
          "",
          `This issue was investigated first, and the user approved the plan in ${planFile}. Read it before anything else and follow its proposed fix. If you find the plan wrong or incomplete once you are in the code, do what is right and say in your report where and why you left the plan.`,
        ]
      : []),
    "",
    FINISH,
  ].join("\n");
};
