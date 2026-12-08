# Finding issues

`issues find` reads the base branch and proposes issues. It never opens one
by itself: what it finds becomes a local draft, and a draft reaches GitHub
only when you open it.

```
issues find                              start a run (default lenses: bugs, checks)
issues find --lens bugs,docs --focus "the auth folder"
issues find --cancel                     stop the run that is going; nothing is kept
issues drafts                            drafts waiting for you, and how the last run went
issues drafts show 3                     print a draft and where its file is
issues drafts open 3 [--yes]             open it as a GitHub issue, as you
issues drafts reject 3 not a bug, by design
```

## How a run goes

1. One run per repo at a time. It takes a `maxSessions` slot, and is refused
   while every slot is busy or while 10 drafts (`finder.maxPending`) are
   waiting for you.
2. The base branch is fetched and checked out, detached, in
   `worktrees/finder`, then set up like an issue's worktree (`copyFiles`,
   `setup`), so sessions can run what they claim. The checkout is removed
   when the run ends.
3. With the `checks` lens, the repo's `checks` run on that commit first
   (the same cached run the verifier uses).
4. The **finder** session looks through the lenses and writes one file per
   finding.
5. The **sceptic** session, fresh and in a clean checkout, gets only each
   claim (title, place, evidence) and tries to disprove it: `KEEP` or
   `DROP <reason>`. What it drops, or says nothing about, is not kept.
6. The survivors, the most severe first, up to 5 a run (`finder.maxDrafts`),
   become drafts.

Steps 5 and 6 are done by the automation, like every other session hand-off:
keep the dashboard, `issues watch` or the MCP server open. `issues find` says
so when nobody runs it.

## Lenses

| lens | looks for |
| --- | --- |
| `bugs` | code that does the wrong thing for an input or state it can really get |
| `checks` | each of the repo's `checks` that fails on the base branch. No session needed: the command failing is the evidence. When the checks cannot be run there at all (setup fails on the base), the run says so instead of reporting nothing |
| `tests` | behaviour that matters and that no test reaches |
| `todos` | TODO / FIXME comments that describe a real defect |
| `docs` | documentation that says something the code does not do |

Default: `bugs` and `checks`. A repo or global skill named `find-issues`
replaces the built-in description of what to look for; the output format and
the rules below stay.

## What keeps the drafts worth reading

- **Evidence or nothing.** A finding without a `path:line` and without a
  failing command or steps that show it is thrown away, and counted as
  malformed in the run's result.
- **Nothing twice.** Both sessions get a list of the open issues, the drafts
  waiting for you and the findings you rejected, with your reason, and the
  sceptic drops what is the same problem in other words. A finding that is
  word for word a known one is dropped before the sceptic sees it.
- **A sceptic you can switch off** with `"check": false`. Its drafts are then
  marked `unchecked`, as are the findings a run that stopped over its budget
  had not got a verdict for yet.
- **A failing check is reported once.** After you open it, the same command
  failing is not reported again for 14 days; after you reject it, never.

## Drafts

A draft is `finder/drafts/<id>.md` under the repo's folder in
`~/.issue-runner`: a `# title` line, then the issue body. Edit it before you
open it; what the file says then is what is opened. `issues drafts` lists the
waiting ones (`--all`: opened and rejected too) with the run going or the
last one, and how you judged drafts so far, per lens. That number is the one
to watch: a lens you mostly reject is not worth its tokens.

Opening shows the whole text and asks (in the dashboard the text is in the
pane, so `o` wants the pane on). Rejected drafts stay on disk: they are
what later runs are told not to report again, so give a reason.

**Security findings.** The finder marks a finding someone could exploit as
`private`. On a public repo `drafts open` refuses it: report it as a private
security advisory instead, or pass `--public` to open it as an issue anyway.

## What a finder session can do

Sessions run without permission prompts, so "only read" is also enforced
where that is cheap:

- The session's `gh` is logged out: it gets an empty `GH_CONFIG_DIR` and no
  token variables, so the real `gh` can do nothing however the session's
  shell orders its PATH.
- A wrapper `gh` is put first on the PATH. It passes read commands (`issue
  list`, `pr view`, …) through with your login and refuses the rest. Where
  the shell puts another `gh` ahead of it, reads fail too; the list of known
  issues is in a file either way.
- `git push` is refused by a hook.

This stops accidents. It is not a sandbox: a session that sets out to undo
these is not stopped. If you log `gh` in through `GH_TOKEN` rather than `gh
auth login`, the wrapper's reads have no login either. Drafts are local files and the checkout is thrown
away, so nothing a session writes there reaches the repo.

The finder is told never to quote a secret value, but it reads a checkout
that may hold your copied `.env`. Read a draft before you open it.

## Config

```json
{
  "finder": {
    "lenses": ["bugs", "checks", "docs"],
    "maxDrafts": 5,
    "maxPending": 10,
    "maxCost": 5,
    "check": true,
    "every": 24,
    "labels": ["found-by-finder"]
  }
}
```

| key | does | default |
| --- | --- | --- |
| `lenses` | what a run looks through when none are named | `bugs`, `checks` |
| `maxDrafts` | drafts one run may leave | 5 |
| `maxPending` | drafts that may wait for you before a run is refused | 10 |
| `maxCost` | estimated dollars one run may use; over it the run stops and keeps what it has | no limit |
| `check` | `false`: no sceptic session | on |
| `every` | hours between runs the automation starts by itself | off |
| `labels` | labels put on an issue opened from a draft (they must exist on the repo) | none |

With `startLabel` among `labels`, an opened draft starts by itself like any
labelled issue.

## On a schedule

`"every": 24` lets the automation start a run when the last one is that old.
It starts only when the base branch has moved since the last run, fewer than
`maxPending` drafts are waiting, a slot is free and no issue is waiting for
one. A scheduled run that fails is reported once and tried again after the
next interval. Turn it on once `issues drafts` shows you open more than you
reject.
