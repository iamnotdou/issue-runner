# Commands

Everything the dashboard does is also a command, for scripts and for agents.


```
issues                        dashboard
issues start 917 912 [--skill investigate]
issues attach 917 [--verifier]
issues pr 917 [--yes]
issues push 917 [--yes]       new commits to its open PR
issues pr-review 70           AI review of PR #70 (reads only)
issues send-back 70 [--yes]   PR #70's problems back to its fixer
issues merge 70 [--yes]       approve + merge what its AI review cleared
issues verify 917
issues release 917            let a parked issue go on: does again what stopped it, once
issues approve 917            a finished investigation becomes the plan; a fixer starts with it
issues reject 917 <what's wrong>   send a finished investigation back to be looked into again
issues settle 917 / unsettle 917
issues discard 917 [--yes]
issues ls [--all] [--json]
issues prs [--all] [--json]   open PRs: AI review, may it merge, what send-back sends
issues events [--since 2h | --after <id>] [--follow] [--json]   the activity log, live
issues find [--lens bugs,docs] [--focus text]   look for new problems on the base branch; findings become local drafts
issues find --cancel          stop the find run that is going
issues drafts [--all] [--json]   drafts waiting for you (--all: opened and rejected too)
issues drafts show 3          print a draft and where its file is
issues drafts open 3 [--public] [--yes]   open a draft as a GitHub issue
issues drafts reject 3 [why]  reject a draft; later runs are told not to report it again
issues watch [--label name]   the automation without the dashboard; --label also starts open issues carrying it
issues skills / where
issues -C <path> …            any command against another repo
```

The automation (verifier hand-off, the waiting queue, PR refresh) runs while
the dashboard or `issues watch` is open. Sessions themselves keep running in
tmux either way. With several open (two dashboards, a dashboard and
`watch`, the MCP server), one runs the automation — whichever claimed
`automation.lock` first — and the others only show; when it stops, or stops
renewing the lock for three minutes, the next one takes over.

The PR commands take PR numbers and follow the same rules as the PRs tab
(`src/rules.ts`): `merge` only merges what a finished AI review of the current
head cleared, checks conflicts live first, and uses `--admin` only as
`adminMerge` allows.

**For scripts:** exit codes are 0 done, 1 failed, 2 refused by a rule (merged
PR, no AI review, an investigation, …), with the reason on stderr. A prompt with
no terminal to ask in is a refusal too — pass `--yes`. `issues ls --json` prints one JSON document on stdout:
`{ "v": 1, "repo": {slug, root, base}, "issues": [{number, title, url, status,
waiting, skill, verdict, round, note, branch, worktree, pr, settled,
updatedAt}] }`, where `pr` is `null` or `{number, url, state:
"open"|"draft"|"merged"|"closed", checks}`. `planReady` is true for a finished
investigation waiting for `approve` or `reject`. `parked` is `null` or `{code, label, at}` for an
issue that stopped on a failure (codes: `rounds`, `no-verdict`,
`session-lost`, `setup`, `fixer-blocked`, `cost`, `pr-rounds`), and `cost` is
what its sessions used so far: `{usd, tokens, unpriced, steps: [{role, round,
usd, tokens}]}`, an estimate at API list prices. Fields may be added; renaming
or removing one bumps `v`.

`issues prs --json` prints `{ "v": 1, repo, "prs": [{number, title, url,
state, author, head, base, checks, mergeable, issue, review, mergeBlocked,
sendBack}] }`: `issue` is the issue-runner issue whose branch it is (or `null`),
`review` is `null` or `{phase, kind, verdict, outdated}`, `mergeBlocked` is
`null` when `issues merge` would go ahead, else `{code, reason}`, and
`sendBack` lists what `issues send-back` would send (`review`, `conflicts`,
`ci`, `merge`).

`issues events --json` prints one event per line (NDJSON), oldest first: `{
"v": 1, id, repo, at, kind, issue, pr, text, problem, approx }`, where `kind` is
one of the Activity tab's kinds (`verified`, `verify-failed`, `pr-opened`,
`checks-failed`, `review-verdict`, `merged`, `merge-failed`, …). Without
`--since` (an ISO time or `90s` / `15m` / `2h` / `3d`) it starts with the last
20. `--follow` keeps it open and prints events as they happen: pipe it into
your own notifier, e.g. `issues events --follow --json | jq -c 'select(.problem)'`.
Every event has a unique `id`; keep the last one you handled and restart with
`--after <id>` to get exactly what came after it, nothing twice and nothing
missed (the MCP `activity` tool takes the same `after`). An id that has been
trimmed out of the log (the newest 10 000 are kept) is refused: fall back to
`--since`.

`issues drafts --json` prints `{ "v": 1, repo, run, "drafts": [{id, title,
lens, severity, where, private, checked, status, file, issue, rejectedNote,
run, createdAt, decidedAt}], rate }`. `status` is `pending`, `opened` or
`rejected`; `file` is the markdown that would be opened; `checked` is false
for a draft no sceptic confirmed. `run` is the find run going or the last
one, or `null`: `{id, phase: "finding"|"checking"|"done", lenses, focus, head,
startedAt, scheduled, cost, result}`, where `result` is `null` while it goes,
else `{at, drafts, dropped: [{title, why, reason}], malformed, problem,
stopped}`. `rate` is `{opened, rejected, byLens}`: how drafts were judged so
far. `issues drafts show <id> --json` prints `{v, draft, markdown}`. More in
[finding issues](finder.md).

Every action command (`add`, `start`, `pr`, `push`, `pr-review`, `pr-review-cancel`, `send-back`,
`merge`, `verify`, `review`, `settle`, `unsettle`, `discard`, `rm`, `find`, `drafts open`, `drafts reject`) takes
`--json` too and prints one report, also when it stops: `{ "v": 1, command,
ok, results: [{issue, pr, outcome, message, url}], error: null | {code,
reason} }`. `outcome` is a stable word (`started`, `waiting`, `opened`,
`pushed`, `nothing-to-push`, `sent-back`, `sent`, `merged`, `auto-merge`, `cancelled`, `skipped`,
…); `error.code` is the rule's refusal code (exit 2), or `null` for a failure
(exit 1).

