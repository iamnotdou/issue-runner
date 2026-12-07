# issue-runner

Bun + TypeScript (strict) + Ink/React CLI and TUI: GitHub issue → worktree → Claude session in tmux → verifier → PR → AI review → merge. `README.md` and `docs/` describe the behaviour; read them before changing a flow.

## Where things go

- **Engine** (`src/*.ts`, `src/pr-review/`, `src/review/`): actions that take a `RepoContext`, without UI. The CLI (`src/cli.ts`) and the TUI (`src/tui/`) both call them.
- **Operations** (`src/operations.ts`): what a CLI command or MCP tool does — rules first, `io.ask` before anything outward-facing, `io.say` per result. The CLI and the MCP server are thin front ends over them; a new command or tool starts here.
- **Rules** (`src/rules.ts`): every "may this happen?" check (merge gate, push, open PR, send back) is a pure function returning `{ code, reason }` or null. The action enforces it itself (e.g. `mergePullRequest` re-checks the merge gate), and front ends call it to explain refusals before asking. A new guard goes here with a test in `test/rules.test.ts`. Front ends only add their own hint or tone per `code`.
- **Session protocol** (`docs/session-protocol.md`): sessions talk to the engine only through files named by env vars, and the automation tick reads them. Keep it that way, and update that document in the same commit when a variable, a line format or what the tick does with it changes.
- **`--json` output** (`src/json.ts`): a public, versioned contract built from the internal records, never a dump of `state.json`. Adding a field is free; renaming, removing or changing the meaning of one bumps `JSON_VERSION`, and `test/json.test.ts` pins the field list. In `--json` mode stdout carries only the JSON; messages go to stderr.
- **Events**: `writeState` logs every issue change to `events.jsonl` (`src/events.ts`); other actions call `logEvent`, which stamps the time and a unique, time-ordered `id`. Readers dedupe and resume by `id` (`eventsAfter`), never by content or time. The file format is internal; `eventJson` is the public shape.

## Checks

`bun run check` runs Biome, `tsc --noEmit` (src and test) and `bun test`. `bun run format` fixes formatting and imports. Biome and TypeScript are dev dependencies: run them through the scripts or `bunx biome` / `bunx tsc` inside this repo, where they resolve to the installed versions.

## Git hooks (husky, installed by `bun install` via `prepare`)

| hook | runs |
| --- | --- |
| `commit-msg` | commitlint, conventional commits (`commitlint.config.js`) |
| `pre-commit` | Biome on staged files |
| `pre-push` | `bun run check` |

When a hook fails, fix the cause and commit again; the hooks stay on.

## Commits

- Conventional: `type(scope): subject`, e.g. `feat(tui): …`, `fix(cli): …`, `refactor(rules): …`, `build: …`. Any subject case.
- Author is the configured git user. No `Co-Authored-By` trailers.
- One commit per step asked for; commit only what was asked.
- The body says what changed for the user and why, in plain words.

## Testing against real behaviour: sandbox only

Run the CLI against a throwaway setup, never against the user's real repos, sessions, tmux windows, worktrees or branches:

```sh
SB=<scratch dir>
export ISSUE_RUNNER_HOME=$SB/home        # separate state and its own tmux session names
export ISSUE_RUNNER_CLAUDE=$SB/bin/claude # fake agent that writes DONE/PASS to the env-var files
export PATH=$SB/bin:$PATH                # fake `gh`: answers `repo view`, refuses everything else
bun src/cli.ts -C $SB/repo <command> </dev/null   # no TTY: prompts refuse without --yes
```

A throwaway `git init` repo and a hand-written `$ISSUE_RUNNER_HOME/repos/<owner>/<name>/state.json` cover most cases. Log the fake `gh` calls and check that nothing outward-facing ran.

## Hard limits

- Pushing, merging, approving or commenting on real PRs happens only when the user asks for that specific action. Merges use `--admin` only through config `adminMerge` (off by default), which the user turns on.
- Ask before anything outward-facing.

## Working style

- Make small in-place edits; leave whole-file rewrites to formatters.
- A question is a question: answer it, and edit only when asked to build.
- Reply in the user's language (Turkish or English), short and concrete.
