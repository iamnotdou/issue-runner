# Contributing

Bug reports, fixes and small features are welcome. For anything larger, open
an issue first so we can agree on the shape before you write it.

## Set up

```sh
git clone https://github.com/iamnotdou/issue-runner
cd issue-runner
bun install          # also installs the git hooks
bun src/cli.ts       # run your checkout (add -C <repo> to point it at a repo)
```

## Check your change

```sh
bun run check        # Biome, type check, tests: what CI and the pre-push hook run
bun run format       # fix formatting and import order
```

## Try it without touching your real work

Point the runner at a throwaway home and a fake `claude`, so it never touches
your real sessions, worktrees or GitHub:

```sh
SB=$(mktemp -d)
export ISSUE_RUNNER_HOME=$SB/home          # separate state and its own tmux session
export ISSUE_RUNNER_CLAUDE=$SB/bin/claude  # a script that writes DONE / PASS to the env-var files
bun src/cli.ts -C $SB/repo <command>
```

[docs/session-protocol.md](docs/session-protocol.md) lists the files a fake
session has to write.

## Where code goes

- **Engine** (`src/*.ts`, `src/pr-review/`, `src/review/`): actions without UI.
- **Operations** (`src/operations.ts`): what a command or MCP tool does. A new
  command or tool starts here; the CLI and the MCP server are thin front ends.
- **Rules** (`src/rules.ts`): every "may this happen?" check is a pure function
  with a test in `test/rules.test.ts`.
- **TUI** (`src/tui/`): the dashboard.

`CLAUDE.md` has the longer version, written for coding agents.

## Commits and pull requests

- Conventional commits: `type(scope): subject`, e.g. `fix(cli): …`,
  `feat(tui): …`. The commit-msg hook checks this.
- The body says what changed for the user and why, in plain words.
- One change per pull request, with a test when it changes behaviour.
- Update the matching page in `docs/` in the same pull request.
- `--json` output is a public contract: adding a field is free; renaming or
  removing one bumps `JSON_VERSION` (`src/json.ts`).
