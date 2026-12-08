# The dashboard

What each tab of `issues` shows and does. For the short version, see the [README](../README.md).

## The flow

```
Issues tab ──enter──► skill picker ──► worktree + Claude session (tmux window issue-<n>)
                                               │ writes report + DONE
                                               ▼
                                     verifier session (window verify-<n>)
                                     PASS ─► verified      FAIL ─► findings typed into
                                                                   the fixer, next round
                                                                   (maxRounds, then failed)
Sessions tab: enter jump in · p open PR · merged PR stays "merged" · s settle (hidden, kept)
```

1. **Issues tab** — every open issue, live from GitHub. `space` selects,
   `enter` starts the selection (or the hovered issue) with a skill:
   `fix`, `investigate`, or any skill in the repo's `.claude/skills` or your
   `~/.claude/skills`. The right pane shows the hovered issue: body, comments,
   and the session's report once there is one.

   **Search:** `f` (or `/`) and type. Every word must match somewhere — the
   number (`912`, `#912`), title, labels, author or description — and the list
   is sorted best match first: a whole word beats the start of a word, which
   beats the middle of one, which beats a fuzzy match (letters in order from a
   word start: `rcnct` → reconnect); the title counts more than labels, labels
   more than the description. Case, accents and Turkish ı/İ are ignored
   (`sifre` finds "Şifre"). Matches are highlighted in the title and labels;
   a hit only in the description says "· in description". While typing, `↑↓`
   move, `ctrl-w` deletes a word, `ctrl-u` the line, `enter` keeps the
   results, `esc` clears.
2. **Sessions** — each issue gets `worktrees/issue-<n>` on branch
   `fix/issue-<n>` from the latest `origin/<base>`, the repo's setup, and a
   Claude session in tmux. At most `maxSessions` fixers work at once; the rest
   wait and start as slots free up. Sessions never push, open PRs or comment
   on GitHub.
3. **Verifier** — when a fixer writes `DONE` and has commits, a fresh session
   reviews the diff against the issue, runs the repo's `checks`, tries to
   break the fix and writes `PASS` or `FAIL: …`. A fail goes back to the
   fixer's session as a message; after `maxRounds` the issue is `failed`.
4. **Sessions tab** — status, live/ended sessions, verdict, diff size and PR
   state for each issue, with the reports and verifier findings in the pane.
   Until Claude starts, a fixer shows `◔ setup` and the step it is on with its
   time (`worktree`, `copy files`, `setup: bun install · 42s`); the pane shows
   the end of the setup output while it runs, and after a setup command fails.
   The list is in sections: **Running** (fixing or verifying), **Waiting**,
   **Needs you** (fixed, verified, failed, blocked), **Merged**, **PR closed**,
   and **Settled** when `h` shows them. A merged PR puts the issue under
   Merged whatever its last status was, and the automation then settles it
   by itself: its sessions close and its worktree and local branch go. It
   waits while a session still works on it, and leaves it alone when the
   worktree has changes or commits the PR never got. `s` on a settled one
   brings it back, and then it stays.
   Under the list, the hovered session's terminal plays live (read-only; the
   verifier's while it judges). The wheel over it scrolls back through its
   history; `enter` goes in to type.

## PRs tab

Every open pull request on the repo (not only issue-runner's): state, checks,
title, author, size, GitHub review decision, AI review verdict and age, with the
hovered PR's branch, AI review and description in the pane. `r` reloads it.

`enter` runs an **AI review** (asks first): a Claude session runs the
`pr-review` skill (`~/.claude/skills/pr-review/SKILL.md`) on the PR's head in a
detached checkout (`worktrees/pr-<n>`, no repo hooks run). The skill reads CI
(failing logs, and whether a failure is the PR's or the base branch's),
mergeability, the linked issue, the repo's CLAUDE.md/AGENTS.md, then the diff:
design, behaviour, complexity, tests (incl. tests deleted to go green),
security, migrations and compatibility, performance, and agent-PR traps. It
ends with one verdict: `MERGE`, `CHANGES: …`, `BLOCKED: …` (conflicts, PR-caused
CI failure, draft) or `WAIT: …` (checks running). A missing human approval
alone is not a block: that's yours to give. The verdict shows in the list
(dimmed once new commits land after it); `enter` while it runs jumps in, and
`c` cancels it (asks first): its session closes and the slot frees. A finished
review's session closes by itself 10 minutes after its verdict, along with its
checkout; the report and verdict stay. It
never posts to GitHub. It takes a session slot. Files: `pr-reviews/<n>/`.

While a review runs, the terminal under the PR list plays its session live
(`t` hides it; the wheel over it scrolls back). The header shows `◌ updating…`
during the 30-second reloads and "updated Ns ago" otherwise.

`m` **merges**, only after a finished AI review that says `MERGE` for the
PR's current head (not a draft, auto-merge not already on). It asks first,
saying exactly what it will do: approve the PR as you (skipped on your own PR —
GitHub doesn't allow approving your own), then `gh pr merge --merge` (or
`"prMergeMethod": "squash" | "rebase"`), with `--auto` when checks are still
running so GitHub merges it once they pass. It doesn't use `--admin`: when
branch rules need another person's approval, the refusal is shown in the list
(`✗ not merged`) and the pane. A maintainer can set `"adminMerge": true`: then
your own PR, once its checks have finished, merges with `--admin` past the
branch rules (the AI review gate and the conflict check still apply; while
checks run it still turns on auto-merge). `o` opens the PR in the browser.

Recently merged PRs (the last 40) stay listed under the open ones; `h` hides
them.

**When a PR can't merge**, `f` sends it back to the issue's fixer session
(PRs made by issue-runner): the AI review's findings, conflicts with the base
(merge it in, never rebase), the PR's failing CI, or a refused merge, written to
`issues/<n>/pr-feedback.md`. The issue goes back to `fixing` (shown in the PR
list), the verifier checks it again, and `p` — on the PRs or Sessions tab —
pushes the new commits to the same PR (asks first). Then `enter` reviews it
again and `m` merges. `m` checks mergeability live first and refuses on
conflicts.

## Branches tab (4)

Every local branch and every branch on origin, one row per name, newest commit
first — read from your local refs (as of your last `git fetch`; the tab never
fetches) and re-read every 15 s. Read-only: nothing here changes a branch.

| column | says |
| --- | --- |
| WHERE | `local`, `origin`, or `both` |
| VS BASE | `↑n` commits only on the branch, `↓n` only on the base; `merged` when nothing is ahead |
| PUSH | the local branch vs its upstream: `✓` in sync, `↑n` not pushed, `↓n` not pulled, `never` pushed, `gone` (deleted on origin) |
| PR | its PR (open first, else the latest merged) |

`●` marks the branch checked out in the main checkout, "· worktree" one in a
worktree. The pane shows where it lives, ahead/behind, the upstream, the last
commit, its PR and issue, then the commits not on the base, the files it
changes and the last commit's message.

Keys: `f` searches names (and authors, last commit subjects) like the Issues
search, `P` / `I` go to its PR / issue, `o` opens it on GitHub, `h` shows local
branches only, `r` re-reads now.

## Activity tab (5)

What happened to your issues and PRs, newest first, grouped by day — the
answer to "what happened while I was away?". Every change to an issue is
logged as it is written (status, round, verifier verdicts, PR opened, checks,
merged, settled, discarded), plus AI PR reviews and their verdicts, blind
reviews, approvals, auto-merge, merges and refusals, pushes, and sessions
recovered after a restart. The log is
`events.jsonl` (the newest 10 000 kept). History from before it existed is
rebuilt once from file times and marked `≈`.

Each kind has its own icon and colour (green verified / checks pass, purple
merged, orange sent back or a failed round, red failures, yellow started; an
AI verdict is coloured by what it says). Steps of one issue a few minutes
apart fold into one row (`fixer done → verifying → verified  6 min ▸`);
`enter` unfolds it. Rows that are new since you last opened the tab carry a
`•`, and the tab's count shows how many arrived while you were elsewhere (red
when one is a problem).

The pane shows the event, what the issue or PR is now, and its whole timeline;
on a day header, that day's tally and every event in it.

Keys: `t` filters (everything / problems only / PRs and merges / sessions),
`f` searches, `I` / `P` go to the issue / PR, `o` opens it on GitHub, `x`
marks everything seen.

## Worktrees tab (6)

Every git worktree of the repo, the main checkout first, re-read every 15 s.
Read-only: nothing here changes a worktree.

| column | says |
| --- | --- |
| WORKTREE | the folder and its branch (or `detached <sha>`) |
| FOR | `main checkout`, `#n` with the issue's status (a fixer's worktree), `AI review PR #n`, `blind review`, `find run`, `checks on the base`, or `not issue-runner's` |
| CHANGES | `clean`, `n changed` (uncommitted and untracked files), or `missing` when the folder is gone |
| VS BASE | `↑n` commits only here, `↓n` only on the base; `merged` when nothing is ahead |

The pane shows the branch, the last commit, the path and every uncommitted
change. `I` / `P` go to the worktree's issue / PR.

## Drafts tab (7)

What `issues find` left for you to judge ([finding issues](finder.md)). The
line under the tabs says what the run is doing, or how the last one ended;
the tab's count is the drafts waiting.

| column | says |
| --- | --- |
| ID | what `issues drafts open` / `reject` take |
| SEV | `high`, `medium` or `low`, as the finder judged it |
| LENS | `bugs`, `checks`, `tests`, `todos` or `docs` |
| FINDING | the draft's title, as its file has it now |
| (flag) | `unchecked` when no sceptic confirmed it, `private` for a security finding, `#n` once opened, `rejected` |

The pane shows the markdown that would be opened as the issue, and the path
of its file: edit it there before opening.

| key | does |
| --- | --- |
| `o` | open the draft as a GitHub issue (asks first; the pane must be on, so you have read it). A `private` one is refused here: use `issues drafts open <id> --public` |
| `x` | reject it (asks first). `issues drafts reject <id> <why>` records a reason |
| `f` | start a find run with the default lenses (asks first) |
| `enter` | jump into the running finder or sceptic session |
| `c` | cancel the running find run |
| `h` | show opened and rejected drafts too |
| `I` | go to the issue an opened draft became |

## Sessions tab keys

| key | does |
| --- | --- |
| `enter` | jump into the fixer's Claude session (`ctrl-b d` comes back; inside tmux: `ctrl-b L`) |
| `w` | jump into the verifier's session |
| `p` | push the branch and open a PR — ready if verified, draft otherwise (asks first) |
| `o` | open the PR (or the issue) in the browser |
| `b` | blind PR review (optional, below): start one on the open PR (asks first), or jump into the running one |
| `v` | run the verifier again (after you changed the worktree yourself) |
| `A` | approve a finished investigation: a fixer starts with its report as the plan (reject from a command or MCP: it needs a note) |
| `l` | release a parked issue: does again what stopped it, once (see [parked issues](configuration.md#parked-issues)) |
| `R` | start the fixer again (resumes its session if it ended) |
| `s` | settle: hide a finished issue. Kept with all its files; the worktree and local branch are removed only when it holds no uncommitted or untracked files and either has no commits or its PR is merged. Otherwise the worktree stays and the message says why. (After a merge whose remote branch is already deleted, commits made later cannot be told from the merged ones: push or move them before settling.) `s` on a settled one brings it back |
| `t` | show / hide the terminal preview under the list |
| `+` / `-` | more / fewer fixers at once (`maxSessions`, saved to config.json; waiting issues start as slots open) |
| `h` | show / hide settled issues |
| `d` | discard: stop sessions, delete worktree + local branch, stop tracking (asks first; reports go to `archive/discarded`; GitHub untouched) |
| `r` | refresh PR state now (it refreshes every 30 s anyway) |

Everywhere: `e` explains the hovered issue in plain Turkish (what was broken,
why, what was done, what no longer happens, where it stands), at any step,
even before it starts. It is written once with `claude -p` (about a minute)
and cached in `explanations/<n>.json`; reopening shows the cache. When the work
moves on after it was written it says so, and `r` writes it again. Close it
with `esc`, also while it is still being written: it lands in the cache.
`"explain": {"model": "opus"}` picks the model (default `sonnet`).

`↑↓`/`jk` move, `g`/`G` top/bottom, `i` toggles the pane, the
mouse wheel scrolls whatever is under the pointer, `tab` or `1`–`5`
switch tabs, `q` quits (sessions keep running).

**Between issues and PRs:** `I` on a PR goes to its issue on the Issues tab
(the issue-runner issue whose branch it is, else the first issue its
`Fixes #n` in its description names); `P` on an issue or a session goes to its PR on the PRs tab
(issue-runner's PR first, else an open PR that closes it). When the target
isn't in the list (a closed issue, an older PR) it opens in the browser.

**Icons** are GitHub's own (Octicons), in its colours: green open, purple
merged, red closed, grey draft. Shown where the state varies (PR rows and badges), not on the all-open issue list. They need a Nerd Font
in the terminal; `ISSUE_RUNNER_ICONS=plain` swaps in plain Unicode shapes.

**Profile photos** show next to who opened an issue and who it's assigned to:
2×1 cells in the list, 4×2 in the pane. They need a terminal that draws
images with the Kitty graphics protocol's Unicode placeholders (Ghostty,
kitty, WezTerm); inside tmux, issue-runner turns on `allow-passthrough` for
its own pane. Photos are fetched once from `github.com/<login>.png` and cached
in `~/.issue-runner/avatars` (converted to PNG with macOS `sips`). Elsewhere,
or until a photo arrives, coloured initials stand in.
`ISSUE_RUNNER_AVATARS=off` turns photos off, `=on` forces them.

## Blind PR review (optional)

An extra step once a PR is open, to judge whether it is ready to merge
without being anchored by the issue or the fixer's report.

1. **Blind.** A fresh session gets the PR as GitHub has it now: its diff
   applied as uncommitted edits on the current base, in an anonymous checkout
   (no branch name, no commit messages, no issue number in any path), plus the
   PR's CI results and mergeability, fetched up front. `gh` and web fetches
   are blocked for it. It writes what it thinks the change does and whether
   it can merge, to `blind-review.md`. It does not re-run checks or install
   anything: CI already ran them.
2. **Compare.** Only once that file is written does the runner hand over the
   issue. The session compares: intent match, coverage, out of scope, and a
   verdict `READY` / `CHANGES: …` / `WRONG TARGET: …`.

It never edits code, pushes, comments on GitHub or sends anything to the
fixer: the result shows in the Sessions pane for you to act on. A running
review takes a session slot. `issues review <n>` starts one from the shell.

Config: `"review": false` turns it off (the `b` key disappears);
`"review": {"model": "opus"}` runs it on another model.

To remove it entirely: delete `src/review/` and the lines that import from it
in `src/launch.ts`, `src/lifecycle.ts`, `src/cli.ts` and `src/tui/app.tsx`
(plus `review` in `src/config.ts`). Its files live in `reviews/` and
`reviews.json` under the repo's home.

