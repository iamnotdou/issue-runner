# Configuration

## Where things live

`~/.issue-runner/repos/<owner>/<repo>/`

- `config.json` — per-repo settings (below)
- `state.json` — every tracked issue, settled ones included
- `worktrees/issue-<n>/` — the worktrees
- `issues/<n>/` — prompts, launch scripts, `report.md`, `verify-report.md`,
  status and verdict files
- `archive/discarded/` — what discarded issues left behind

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
  "claudeCommand": "/opt/bin/claude",
  "claudeArgs": ["--dangerously-skip-permissions"]
}
```

All optional. `baseBranch` defaults to the GitHub default branch. `claudeArgs`
defaults to skipping permission prompts, because sessions run unattended — set
it to `[]` to approve tools yourself by jumping into the session.
`claudeCommand` is the `claude` every session runs (fixer, verifier, reviews,
explanations): a path to the binary or to a wrapper script that takes the same
arguments. It defaults to `claude` on your PATH.

