# Configuration

## Where things live

`~/.issue-runner/repos/<owner>/<repo>/`

- `config.json` — per-repo settings (below)
- `state.json` — every tracked issue, settled ones included
- `worktrees/issue-<n>/` — the worktrees
- `issues/<n>/` — prompts, launch scripts, `report.md`, `verify-report.md`,
  status and verdict files
- `archive/discarded/` — what discarded issues left behind
- `baseline/<sha>-<key>/` — what each check did on a base commit, for the verifier;
  `worktrees/baseline` is the worktree they run in (safe to delete, both)

tmux session: `ir-<owner>-<repo>`, one window per fixer (`issue-<n>`) and
verifier (`verify-<n>`).

## config.json

```json
{
  "baseBranch": "dev",
  "copyFiles": [".env"],
  "setup": ["bun install"],
  "checks": ["bun run typecheck", "bun run lint"],
  "maxSessions": 3,
  "maxRounds": 2,
  "maxCost": 15,
  "autoSendBack": true,
  "autoPush": true,
  "startLabel": "ai-agent",
  "labelSkills": { "plan-first": "investigate" },
  "closeWindows": true,
  "notify": "both",
  "finder": { "lenses": ["bugs", "checks"], "maxCost": 5 },
  "claudeCommand": "/opt/bin/claude",
  "claudeArgs": ["--dangerously-skip-permissions"]
}
```

All optional. `checks` are what the verifier runs; they also run once on the
base commit, so a check that was already failing there is not held against the
fix ([session protocol](session-protocol.md)). `baseBranch` defaults to the GitHub default branch. `claudeArgs`
defaults to skipping permission prompts, because sessions run unattended — set
it to `[]` to approve tools yourself by jumping into the session.
`claudeCommand` is the `claude` every session runs (fixer, verifier, reviews,
explanations): a path to the binary or to a wrapper script that takes the same
arguments. It defaults to `claude` on your PATH. `finder` is for `issues find`;
its keys are in [finding issues](finder.md#config).


## Parked issues

An issue that stops on a failure is **parked**: the automation leaves it alone
until you release it (`l` on the Sessions tab, `issues release <n>`, the
`release_issue` MCP tool) or act on it yourself (a message, a new start,
verify again). Releasing does again what stopped it, once. An issue over its
budget is the exception: it moves only through a release, because that is what
raises the budget.

| Parked because | Releasing it |
| --- | --- |
| out of rounds: the verifier failed it `maxRounds` times | sends the findings to the fixer for one more round |
| no verdict: the verifier ended without `PASS` or `FAIL` | starts a fresh verifier |
| session lost: it was gone again right after being recovered | starts that session again |
| setup failed | runs `setup` again, then starts the fixer |
| needs an answer: the fixer wrote `BLOCKED` | refused: send the fixer a message |
| over budget: `maxCost` reached | allows another `maxCost` on top of what is used and carries on |
| PR sent back too often (`autoSendBack`) | lets the automation send it back again |

A session that hits a usage or rate limit is not detected as such: it sits in
its window like any waiting session.

## Cost

Every session's tokens are read from its Claude Code transcript and shown per
issue in the Sessions pane, `issues ls` and `--json`: in total, for the fixer
(one session across its rounds) and for each verifier. The dollar figure is an
estimate at API list prices; on a subscription nothing is billed per token.
AI PR reviews, blind reviews and explanations are not counted.

`maxCost` is that estimate, in dollars, for one issue. When a working issue
reaches it, its windows are closed (the sessions stay resumable) and it is
parked. It is checked about every 30 seconds, so an issue can overshoot a
little. Prices are built in (`src/usage.ts`); `prices` overrides or adds one
per model id prefix, in dollars per million tokens:

```json
{ "prices": { "claude-opus-5-5": { "input": 4, "output": 20, "cacheRead": 0.2 } } }
```

A model with no price is shown with a `+` after the dollars and listed as
`unpriced` in `--json`: its tokens count, its dollars don't.

## After the PR opens: `autoSendBack` and `autoPush`

Both are off unless you turn them on.

- `autoSendBack`: when an issue's open PR has failing CI, a finished AI review
  asking for changes, or conflicts, the problems go to its fixer by
  themselves, as `f` on the PRs tab does. It waits until every local commit is
  pushed, never sends twice for the same PR head, and after `maxRounds`
  automatic send-backs it parks the issue instead. Sending one back by hand
  starts that count over. It stays within `maxSessions`, does not start AI
  reviews (it only acts on one you ran), and leaves a refused merge to you.
- `autoPush`: once the issue is verified again, its new commits are pushed to
  the same PR. **This acts on GitHub without asking**, which is why it is its
  own setting. Only verified work is pushed, and never for a parked issue.

They run with the PR refresh (about every 30 seconds), in whichever process
holds the automation. A follow-up that fails (a rejected push, no network) is
reported once in the Activity tab and tried again ten minutes later. With both on, a PR whose CI fails gets a new fixer
round, a new verification and a new push without a keypress.

## Starting from a label: `startLabel`

With `startLabel` set (or `issues watch --label <name>` for one run), every
open issue carrying that label is started as if you had picked it in the
dashboard, within `maxSessions`; the rest wait for a slot. It is looked up
with the PR refresh, about every 30 seconds, by whichever process holds the
automation. Only GitHub reads are made: no label is removed and no comment is
written. What was started is remembered in `label-started.json`.

- An issue is started once per labelling. One you discard, or that was
  already tracked, is not started again while the label stays on; take the
  label off and put it on again to start it again.
- `labelSkills` maps other labels on the issue to a skill. The first match
  wins; without one it is `fix`.

## Plan first: investigate, approve, fix

Start an issue with the `investigate` skill (from the dashboard, a command, or
a label mapped to it in `labelSkills`). No code is written. When it finishes
the issue shows as **plan ready**:

- **Approve** (`A` on the Sessions tab, `issues approve <n>`, `approve_plan`):
  the report is kept as `issues/<n>/plan.md`, and a fixer starts that is told
  to read and follow it, and to say in its report where it left the plan.
- **Reject** (`issues reject <n> <what is wrong>`, `reject_plan`): the note
  goes back to the same session, which looks again and writes a new report.

## Quieter windows and louder events

- `closeWindows: true` closes tmux windows that have nothing left to do: a
  verifier's once its verdict is read, and a fixer's once its PR is open and
  verified. The sessions stay resumable, and anything sent back reopens the
  fixer. Off by default: windows stay until the issue is settled.
- `notify` tells you when work finishes or stops (a finished fixer or plan, a
  verdict, a parked issue, failing checks, an AI review verdict, a merge, a
  problem): `"sound"`, `"banner"` (a macOS notification), or `"both"`. macOS
  only; elsewhere it does nothing. Off by default.
