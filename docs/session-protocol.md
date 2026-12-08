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
| `ISSUE_RUNNER_SESSION` | — | the session's role (`fixer`, `verifier`, `pr-review`, `blind-review`, `explain`, `finder`, `finder-check`); an `issues mcp` started under it is read-only |
| `ISSUE_RUNNER_REPORT` | fixer | markdown report: what was found, what changed and why, how it was checked |
| `ISSUE_RUNNER_STATUS` | fixer | one line, written last: `DONE`, or `BLOCKED: <reason>` |
| `ISSUE_RUNNER_VERIFY_REPORT` | verifier | markdown findings: each check's result, problems with file:line |
| `ISSUE_RUNNER_VERDICT` | verifier | one line, written last: `PASS`, or `FAIL: <main problem>` |
| `ISSUE_RUNNER_BASELINE` | launch script | verifier only, when the repo has `checks`: what each check did on the base commit, one `pass\t<command>` or `fail\t<command>` line per check |
| `ISSUE_RUNNER_STAGE` | launch script | `<step>\t<unix seconds>` while setting up; the file is removed right before Claude starts |

What the tick does with them:

- `STATUS` exactly `DONE`: with commits on the branch, a fresh verifier
  starts; with none (or an `investigate` session) the issue is `fixed`.
- `STATUS` starting `BLOCKED`: the issue is `blocked`, with the rest of the
  line as its note. A failing `setup` command writes this too. Either way it
  is parked (below).
- `STAGE` present: the dashboard shows the fixer as setting up, with that
  step. The `setup` commands' output also goes to `issues/<n>/setup.log`,
  emptied each time setup runs.
- `VERDICT` starting `PASS`: `verified`. Starting `FAIL`: the verifier's
  findings are typed into the fixer's session (or its ended session is
  resumed with them) for another round, up to `maxRounds`, then `failed`.
  PR feedback from `f` arrives the same way, pointing at
  `issues/<n>/pr-feedback.md`.
- Neither, and the verifier's `verify-ended` marker is there: the issue is
  `blocked` with a note starting `no verdict`, and the dashboard shows it as
  "no verdict". Nothing retries by itself; verify again (`v`, `issues verify`).
  While the verifier is still running, a missing or unreadable line just waits,
  and a verdict written later (a verifier resumed by hand) still counts.
- The status file is cleared before a fixer starts or gets a message, and the
  verdict files before a verifier starts, so only fresh lines count. Write the
  report first and the status or verdict line last: the line is the signal.

An issue whose step fails (GitHub cannot read it, a file cannot be read) is
that issue's problem: the tick logs it once as a `problem` event and goes on
with the other issues, the reviews and the waiting queue. It tries that
issue again on the next tick.

The session must stay interactive. Follow-up messages are typed into its tmux
window, and an ended session is resumed with `--resume <session-id>`. The
launch script touches `ended` / `verify-ended` when the process exits.

**Plan.** An `investigate` session writes its report and `DONE` like any
fixer and changes no code; the issue is then `fixed` and counts as plan ready.
Approving copies the report to `issues/<n>/plan.md` and starts a `fix` session
whose prompt points at that file. Rejecting types the user's note into the
investigating session, which writes a new report and `DONE` again.

**Parked.** Every stop on a failure (out of rounds, no verdict, a session
lost twice, a failed setup, a `BLOCKED` fixer, `maxCost` reached, a PR sent
back `maxRounds` times) sets `parked` on the issue with its reason. The tick
starts no session for a parked issue; any change of status clears it, so
releasing it or acting on it by hand lets it move again. The reasons and what
releasing does are in [configuration](configuration.md#parked-issues).

**Cost.** The tick reads each working issue's session transcripts (Claude
Code's own `.jsonl` files, found by session id) about every 30 seconds when
`maxCost` is set, and parks the issue once the estimate reaches it.
`ISSUE_RUNNER_TRANSCRIPTS` points this at another folder (the tests use it).

**Baseline checks.** A check that already fails on the base is not the
fixer's failure. Before Claude starts, the verifier's launch script runs the
repo's `checks` on the commit the branch left the base at (`git merge-base`),
in one shared worktree, `worktrees/baseline`, after the same `copyFiles` and
`setup` as a fixer. Results go to `baseline/<sha>-<key>/results` (`key` changes with the `checks`,
`setup` and `copyFiles` used), each check's output to `check-<n>.log` beside it, and the verifier is told to count only what
the change adds. A base commit is checked once and its results reused; runs
wait for each other through `baseline/lock`, and `STAGE` says `baseline checks`
while one runs. When the base can't be checked out
or its setup fails, the file is missing and the verifier is told to say so: the
baseline never stops a verification.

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

**Find run** (`finder/runs/<id>/`, in `worktrees/finder`; see
[finding issues](finder.md)). Two sessions, one after the other:

| variable | who writes it | what goes in it |
| --- | --- | --- |
| `ISSUE_RUNNER_FINDINGS` | finder | a folder: one `<name>.md` per finding |
| `ISSUE_RUNNER_VERDICTS` | sceptic | a folder: one file per finding, named as the finding, holding `KEEP` or `DROP <reason>` |
| `ISSUE_RUNNER_KNOWN` | — | a file listing open issues, waiting drafts and rejected findings: not to be reported again |
| `ISSUE_RUNNER_BASELINE` | launch script | with the `checks` lens: the base's check results, as for the verifier |
| `ISSUE_RUNNER_FIND_DONE` | finder, sceptic | one line, written last: `DONE`, or `BLOCKED: <reason>` |

A finding file is `key: value` lines, a `---` line, then the issue body:

```
title: <one line>
lens: <bugs | tests | todos | docs>
severity: <high | medium | low>
where: <path:line>, <path:line>
evidence: <the command that fails, or the steps that show it>
private: <yes | no>
---
<the issue body in markdown>
```

A file without a title, a `path:line`,
evidence or a body is dropped; `severity` defaults to `medium`. `private`
marks a security finding and fails closed: anything but `no` counts as yes.
Only `where` and `evidence` may run over several lines.

What the tick does: when the finder's done line appears (or its session
ended, or its window is gone), its window is closed, the checkout is reset to
the base commit and the sceptic starts with the claims (`claims.md`: name,
title, place, evidence). When the sceptic's done line appears, the findings
it kept become drafts, the most severe first up to `finder.maxDrafts`, and
the checkout is removed. A failing check is a finding without either
session. No sceptic runs with `finder.check: false`, when nothing parsed, or
when everything was word for word already known. With `finder.maxCost` set,
the run's transcripts are read about every 30 seconds and the run is stopped
once the estimate reaches it; what it had found is kept, unchecked if the
sceptic had not judged it. The launch scripts log the session's `gh` out (an
empty `GH_CONFIG_DIR`, no token variables), put a `gh` that only passes read
commands first on PATH, and set a `pre-push` hook that refuses. A cancel
writes a `cancelled` marker first, and the tick leaves a run with that marker
alone.

**AI PR review** (`pr-reviews/<n>/`, the `pr-review` skill): the report goes to
`PR_REVIEW_REPORT`, and one verdict line goes to `PR_REVIEW_VERDICT`, starting
`MERGE`, `CHANGES:`, `BLOCKED:` or `WAIT:`. The **blind review** gets its file
paths in its prompt, not as variables; its verdict is `READY`, `CHANGES: …` or
`WRONG TARGET: …`.

