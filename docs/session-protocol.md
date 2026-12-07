# Session protocol


A session never calls issue-runner. It reads its prompt, works in its
worktree, and writes plain files whose paths it gets from environment
variables. The automation tick (every 2 s, in the dashboard or `issues
watch`) reads those files and moves the issue on. Anything that writes the
same files works as a session, which is how the tests run a fake `claude`.

**Fixer and verifier** (launched by `issues/<n>/run.zsh` and `verify.zsh`, in
`worktrees/issue-<n>`):

| variable | who writes it | what goes in it |
| --- | --- | --- |
| `ISSUE_RUNNER_ISSUE` | — | the issue number |
| `ISSUE_RUNNER_SESSION` | — | the session's role (`fixer`, `verifier`, `pr-review`, `blind-review`, `explain`); an `issues mcp` started under it is read-only |
| `ISSUE_RUNNER_REPORT` | fixer | markdown report: what was found, what changed and why, how it was checked |
| `ISSUE_RUNNER_STATUS` | fixer | one line, written last: `DONE`, or `BLOCKED: <reason>` |
| `ISSUE_RUNNER_VERIFY_REPORT` | verifier | markdown findings: each check's result, problems with file:line |
| `ISSUE_RUNNER_VERDICT` | verifier | one line, written last: `PASS`, or `FAIL: <main problem>` |
| `ISSUE_RUNNER_STAGE` | launch script | `<step>\t<unix seconds>` while setting up; the file is removed right before Claude starts |

What the tick does with them:

- `STATUS` exactly `DONE`: with commits on the branch, a fresh verifier
  starts; with none (or an `investigate` session) the issue is `fixed`.
- `STATUS` starting `BLOCKED`: the issue is `blocked`, with the rest of the
  line as its note. A failing `setup` command writes this too.
- `STAGE` present: the dashboard shows the fixer as setting up, with that
  step. The `setup` commands' output also goes to `issues/<n>/setup.log`,
  emptied each time setup runs.
- `VERDICT` starting `PASS`: `verified`. Starting `FAIL`: the verifier's
  findings are typed into the fixer's session (or its ended session is
  resumed with them) for another round, up to `maxRounds`, then `failed`.
  PR feedback from `f` arrives the same way, pointing at
  `issues/<n>/pr-feedback.md`.
- The status file is cleared before a fixer starts or gets a message, and the
  verdict files before a verifier starts, so only fresh lines count. Write the
  report first and the status or verdict line last: the line is the signal.

The session must stay interactive. Follow-up messages are typed into its tmux
window, and an ended session is resumed with `--resume <session-id>`. The
launch script touches `ended` / `verify-ended` when the process exits.

**Lost sessions** (a restart, or tmux stopped): a session is lost when its
step is in progress (`fixing` / `verifying`, a review without a verdict) but it
has no window, no `ended` marker and no status or verdict line. After two
ticks in a row the tick recovers it: a lost fixer is resumed with its context
and told it was interrupted, and a lost verifier starts fresh. If it is lost
again before it was seen running, the issue becomes `blocked` instead of
looping. A lost AI PR review or blind review (older than a minute) is marked
ended so it frees its slot; run it again. Each recovery is a `recovered` row
in the Activity tab. A session that ended on its own (`ended` touched) is left
alone, and so is one whose window you closed after it ended.

**AI PR review** (`pr-reviews/<n>/`, the `pr-review` skill): the report goes to
`PR_REVIEW_REPORT`, and one verdict line goes to `PR_REVIEW_VERDICT`, starting
`MERGE`, `CHANGES:`, `BLOCKED:` or `WAIT:`. The **blind review** gets its file
paths in its prompt, not as variables; its verdict is `READY`, `CHANGES: …` or
`WRONG TARGET: …`.

