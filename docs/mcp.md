# Claude Code (MCP) and the orchestrator


`issues mcp` serves issue-runner as an MCP server on stdio, scoped to one repo.
Add it to Claude Code once:

```sh
claude mcp add issue-runner -- issues -C ~/path/to/repo mcp
```

Then ask Claude in plain words ("what's verified?", "start 917 and 912",
"why did 905 fail?", "review PR 931", "send it back"). The tools are few and
outcome-shaped, and return the same versioned JSON as `--json`:

| tool | does |
| --- | --- |
| `work_status` | tracked issues, skills, session limit, who runs the automation |
| `issue_details` | one issue plus the fixer's and verifier's reports |
| `list_prs` | open PRs with AI review, `mergeBlocked`, `sendBack` |
| `pr_review_report` | the AI review's full report |
| `activity` | the event log (`since`, `after`, `limit`); with `after` and `wait_seconds` (max 300) it waits until something new happens, so an agent can follow the work without polling. `last` is the cursor for the next call |
| `start_issues` | start or resume fixers (with a skill) |
| `open_pr` / `push_to_pr` | push and open the PR / push new commits (GitHub, as you) |
| `review_pr` | AI review with the pr-review skill (reads only) |
| `cancel_pr_review` | stop a running AI review and close its session |
| `send_back` | a PR's problems back to its fixer |
| `merge_pr` | approve and merge what its AI review cleared (marked destructive) |
| `message_fixer` | type a message into a fixer: answer a blocked one, or ask for more (it is verified again after) |
| `verify_again` | a fresh verifier on the branch |
| `approve_plan` | approve a finished investigation: a fixer starts with its report as the plan |
| `reject_plan` | send a finished investigation back with what is wrong with the plan |
| `release_issue` | let a parked issue go on: does again what stopped it, once (refused for a fixer waiting for an answer: use `message_fixer`) |
| `settle_issue` | done with an issue: close its sessions, hide it, remove its worktree once merged and holding no uncommitted work |
| `find_issues` / `cancel_find` | start a find run on the base branch (lenses, focus) / stop it. Nothing is written to GitHub |
| `list_drafts` | the drafts a find run left, the run going or last, and how drafts were judged so far; with `draft`, one draft's full text |
| `reject_draft` | reject a draft, with why; later runs are told not to report it again |
| `open_draft` | open a draft as a GitHub issue (GitHub, as you). A security finding on a public repo needs `public: true` |

The rules are the CLI's and the dashboard's; a refusal comes back as an error
with its `code`. Claude Code asks you before each tool call. That is the
confirmation, so allow the read-only ones if you like
(`mcp__issue-runner__work_status`, `…issue_details`, `…list_prs`,
`…pr_review_report`, `…activity`, `…list_drafts`) and keep asking for
`open_pr`, `push_to_pr`, `merge_pr` and `open_draft`. While the server runs it also keeps the automation going,
unless the dashboard or `issues watch` already does.

**Inside issue-runner's own sessions it is read-only.** Fixers, verifiers and
reviewers run without permission prompts, so nothing would ask before a tool
acts. Their launchers set `ISSUE_RUNNER_SESSION`, and a server started under
it offers only the read-only tools and leaves the automation alone. Even so,
register the server where you want it (`claude mcp add -s local` in your own
checkout), not user-wide.

## Orchestrator: a Claude that runs the loop

A Claude Code session can drive the whole flow while you watch the dashboard:
start the issues you name, open PRs once verified, review them, send them
back, merge, settle, and hand you anything that needs a decision.
`orchestrator/` holds its playbook (`CLAUDE.md`) and its permissions
(`.claude/settings.json`): reading, starting, reviewing, sending back,
messaging fixers and settling run on their own; `open_pr`, `push_to_pr` and
`merge_pr` ask you each time.

```sh
mkdir ~/orchestrate-myrepo && cd ~/orchestrate-myrepo
git clone --depth 1 https://github.com/iamnotdou/issue-runner /tmp/issue-runner
cp -R /tmp/issue-runner/orchestrator/. .
claude mcp add -s local issue-runner -- issues -C ~/path/to/repo mcp
claude          # then: "run 917, 912 and 905"
```

Open the dashboard (`issues -C ~/path/to/repo`) next to it, e.g. in a tmux
split. Both read and write the same state, so every step shows up there as
it happens; the Activity tab is the orchestrator's log. It follows the work
with `activity` (`after` + `wait_seconds`), so it wakes within a second of
each event instead of polling. The server is registered for that folder
only, so the sessions it starts never see it.

