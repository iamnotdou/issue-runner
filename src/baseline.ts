// The checks on the base, before the verifier judges. A check that already
// fails on the commit the branch left the base at is not the fixer's failure,
// and the verifier can only know that if somebody ran it there. The verifier's
// launch script does, once per base commit, in one shared worktree
// (`worktrees/baseline`), and hands the result to the verifier as
// $ISSUE_RUNNER_BASELINE (docs/session-protocol.md).
import { createHash } from "node:crypto";
import { join } from "node:path";
import { shellQuote } from "./exec";
import type { RepoContext } from "./repo";

export const baselineDir = (repo: RepoContext): string => join(repo.home, "baseline");
export const baselineWorktree = (repo: RepoContext): string => join(repo.worktreesDir, "baseline");

export type BaselineResult = { check: string; passed: boolean };

/** `pass\t<command>` / `fail\t<command>` lines → results; lines that are neither are dropped. */
export const parseBaseline = (text: string): BaselineResult[] =>
  text.split("\n").flatMap((line) => {
    const m = /^(pass|fail)\t(.+)$/.exec(line);
    return m ? [{ check: m[2] as string, passed: m[1] === "pass" }] : [];
  });

/**
 * zsh for the verifier's launch script, run in the issue's worktree before
 * Claude starts. Empty when the repo has no `checks`. It never stops the
 * verifier: when the base can't be checked out or set up, it says so and the
 * results file is simply missing.
 */
export const baselineBlock = (repo: RepoContext): string => {
  const checks = repo.config.checks ?? [];
  if (checks.length === 0) return "";
  const home = shellQuote(baselineDir(repo));
  // Results belong to a base commit and to what was run on it: other checks or setup, other results.
  const key = createHash("sha256")
    .update(JSON.stringify([checks, repo.config.setup ?? [], repo.config.copyFiles ?? []]))
    .digest("hex")
    .slice(0, 8);
  const wt = shellQuote(baselineWorktree(repo));
  const base = shellQuote(repo.defaultBranch);
  const copy = (repo.config.copyFiles ?? [])
    .map((file) => {
      const from = shellQuote(join(repo.root, file));
      const to = shellQuote(file);
      return `      [[ -f ${from} && ! -e ${to} ]] && mkdir -p "$(dirname ${to})" && cp ${from} ${to}`;
    })
    .join("\n");
  const setup = (repo.config.setup ?? [])
    .map(
      (cmd) =>
        `      echo ${shellQuote(`▸ ${cmd}`)} >> "$dir/setup.log"; zsh -c ${shellQuote(cmd)} >> "$dir/setup.log" 2>&1 || exit 1`,
    )
    .join("\n");
  const run = checks
    .map(
      (cmd, i) =>
        `      if zsh -c ${shellQuote(cmd)} > "$dir/check-${i + 1}.log" 2>&1; then r=pass; else r=fail; fi\n` +
        `      printf '%s\\t%s\\n' "$r" ${shellQuote(cmd)} >> "$dir/results.tmp"; echo "  $r  "${shellQuote(cmd)}`,
    )
    .join("\n");
  return `baseline() {
  local ref sha dir owner got lock=${home}/lock
  rm -f "$ISSUE_RUNNER_STAGE"
  ref=$(git rev-parse --verify --quiet origin/${base} || git rev-parse --verify --quiet ${base}) || return 0
  sha=$(git merge-base HEAD "$ref") || return 0
  dir=${home}/$sha-${key}
  export ISSUE_RUNNER_BASELINE="$dir/results"
  [[ -f "$dir/results" ]] && return 0
  mkdir -p ${home}
  # One baseline run at a time: they share a worktree. The lock is a symlink
  # naming its owner's pid, made in one step. A dead owner's is moved aside and
  # looked at again, so a waiter never removes the lock another one just took.
  until ln -s $$ "$lock" 2>/dev/null; do
    owner=$(readlink "$lock" 2>/dev/null)
    if [[ -n "$owner" ]] && ! kill -0 "$owner" 2>/dev/null; then
      if mv "$lock" "$lock.$$" 2>/dev/null; then
        got=$(readlink "$lock.$$"); rm -f "$lock.$$"
        [[ "$got" == "$owner" ]] || ln -s "$got" "$lock" 2>/dev/null
      fi
      continue
    fi
    echo "waiting for another baseline run…"; sleep 3
  done
  {
    [[ -f "$dir/results" ]] && return 0
    echo "▸ baseline: the checks on the base commit \${sha[1,9]}"
    [[ -n "$ISSUE_RUNNER_STAGE" ]] && printf '%s\t%s\n' 'baseline checks' "$(date +%s)" > "$ISSUE_RUNNER_STAGE"
    git worktree prune
    if [[ -d ${wt} ]]; then git -C ${wt} checkout -q -f --detach "$sha"; else git worktree add -q --detach ${wt} "$sha"; fi \\
      || { echo "baseline skipped: could not check out the base commit"; return 0; }
    mkdir -p "$dir"; rm -f "$dir/results.tmp"; : > "$dir/setup.log"
    (
      cd ${wt} || exit 1
${copy || "      :"}
${setup || "      :"}
${run}
    ) && mv "$dir/results.tmp" "$dir/results" \\
      || { rm -f "$dir/results.tmp"; echo "baseline skipped: setup failed on the base commit (see $dir/setup.log)"; }
  } always {
    [[ "$(readlink "$lock" 2>/dev/null)" == $$ ]] && rm -f "$lock"
  }
}
baseline`;
};
