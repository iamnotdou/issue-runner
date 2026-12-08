# issue-runner

One Claude Code session per GitHub issue, each in its own git worktree, then a
fresh verifier session that checks the work. A terminal dashboard to pick
issues, watch the sessions, jump into one, open PRs, review them and merge.

![The issue-runner dashboard: sessions being fixed, verified, waiting and merged, with the selected issue's pull request, verifier findings and report](docs/sessions.svg)

Run `issues` inside any git checkout with a GitHub remote and it works on that
repo. Nothing is written into the repo itself: state, worktrees and reports
live under `~/.issue-runner`.

## Install

With Homebrew, which also installs Bun, `gh` and `tmux`:

```sh
brew install iamnotdou/tap/issue-runner
```

Or with Bun:

```sh
bun add -g run-issues
```

Either puts `issues` on your PATH. You need:

| Tool | Why |
| --- | --- |
| [Bun](https://bun.sh) 1.2 or newer | runs the CLI (Node is not supported) |
| [`gh`](https://cli.github.com), logged in | reads issues and PRs, opens and merges PRs |
| [`claude`](https://docs.claude.com/en/docs/claude-code) | the sessions |
| `tmux`, `git`, `zsh` | one tmux window per session, one worktree per issue |

Built and used on macOS. On Linux the test suite passes in CI, but daily use
is untested; profile photos in the dashboard need macOS `sips`.

## Use

```sh
cd ~/code/my-repo
issues
```

1. **Pick issues.** The Issues tab lists every open issue. `space` selects,
   `enter` starts them with a skill (`fix`, `investigate`, or any skill in the
   repo's `.claude/skills` or your `~/.claude/skills`).
2. **A session works on each.** Every issue gets its own worktree on branch
   `fix/issue-<n>` and a Claude session in a tmux window. It writes a report
   and `DONE` when it finishes.
3. **A verifier checks it.** A fresh session reviews the diff against the
   issue, runs your checks and tries to break the fix. `PASS` marks the issue
   verified; `FAIL` sends the findings back to the fixer for another round.
4. **You decide.** In the Sessions tab, `enter` jumps into a session, `p`
   opens the PR, and a merged issue is tidied up by itself.

```
Issues tab ──enter──► skill picker ──► worktree + Claude session (tmux window issue-<n>)
                                               │ writes report + DONE
                                               ▼
                                     verifier session (window verify-<n>)
                                     PASS ─► verified      FAIL ─► findings typed into
                                                                   the fixer, next round
```

## What it does on its own, and what it asks first

Sessions run without permission prompts by default, because they work
unattended. Keep that in mind when you point it at a repo.

- **Sessions never push, open PRs or comment on GitHub.** They work in their
  worktree and write files.
- **Pushing, opening a PR and merging happen only when you ask,** from the
  dashboard, a command or an MCP tool, and each asks before it acts. The one
  exception is yours to turn on: `autoPush` pushes verified follow-up commits
  to a PR that is already open.
- **`issues find` only proposes.** Its findings are local drafts; an issue is
  opened on GitHub only when you open a draft, after it shows you the text.
- **Failures park.** An issue that runs out of rounds, loses its session or
  reaches its cost budget stops and waits for you; nothing retries by itself.
- **Merging needs a finished AI review of the PR's current head** and never
  bypasses branch protection unless you turn on `adminMerge` yourself.
- **To approve every tool call yourself,** set `"claudeArgs": []` in the
  repo's config and jump into the session.

## More

| Document | What it covers |
| --- | --- |
| [The dashboard](docs/dashboard.md) | every tab and key: issues, sessions, PRs, branches, activity, worktrees, drafts, blind PR review |
| [Commands](docs/commands.md) | the same actions as commands, with `--json` for scripts |
| [Finding issues](docs/finder.md) | `issues find`: a session reads the base branch, a sceptic checks it, and what survives is a draft you open or reject |
| [Claude Code (MCP) and the orchestrator](docs/mcp.md) | drive issue-runner from a Claude session |
| [Configuration](docs/configuration.md) | `config.json`, and where state lives |
| [Session protocol](docs/session-protocol.md) | how sessions and the runner talk through files |

## Development

```sh
git clone https://github.com/iamnotdou/issue-runner
cd issue-runner
bun install
bun src/cli.ts      # run your checkout (add -C <repo> to point it at a repo)
bun run check       # Biome, type check, tests
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
