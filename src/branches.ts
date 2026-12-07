// The Branches tab's data: every local branch and every origin branch, one row
// per name, read from the local refs (as of your last fetch; nothing here
// fetches). Read-only: nothing in this file changes a branch.
import { exec } from "./exec";
import type { RepoContext } from "./repo";

export type BranchSummary = {
  name: string;
  local: boolean;
  remote: boolean;
  /** The branch checked out in the main checkout. */
  current: boolean;
  sha: string;
  /** Last commit, ISO date. */
  date: string;
  author: string;
  subject: string;
  /** The local branch's upstream, e.g. origin/fix/x. */
  upstream: string | null;
  /** Local vs its upstream: commits not pushed / not pulled; gone when the upstream was deleted. */
  unpushed: number;
  unpulled: number;
  upstreamGone: boolean;
  /** vs the base branch (origin/<base>): commits only on this branch / only on the base. Null when git can't say. */
  ahead: number | null;
  behind: number | null;
  /** Where a worktree has it checked out. */
  worktree: string | null;
};

const SEP = "\x1f";

const baseRefOf = async (repo: RepoContext): Promise<string> => {
  const remote = await exec(["git", "rev-parse", "--verify", "--quiet", `origin/${repo.defaultBranch}`], repo.root);
  return remote.code === 0 ? `origin/${repo.defaultBranch}` : repo.defaultBranch;
};

const worktreesByBranch = async (repo: RepoContext): Promise<Map<string, string>> => {
  const r = await exec(["git", "worktree", "list", "--porcelain"], repo.root);
  const out = new Map<string, string>();
  let path = "";
  for (const line of r.stdout.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
    // The main checkout isn't a worktree in the tab's sense; `current` covers it.
    else if (line.startsWith("branch refs/heads/") && path !== repo.root)
      out.set(line.slice("branch refs/heads/".length), path);
  }
  return out;
};

const FIELDS = [
  "%(refname)",
  "%(objectname:short)",
  "%(committerdate:iso-strict)",
  "%(authorname)",
  "%(subject)",
  "%(upstream:short)",
  "%(upstream:track,nobracket)",
  "%(HEAD)",
];

type RawRef = Omit<BranchSummary, "local" | "remote" | "worktree"> & { ref: string };

const parseTrack = (track: string): { unpushed: number; unpulled: number; upstreamGone: boolean } => ({
  unpushed: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
  unpulled: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
  upstreamGone: track.includes("gone"),
});

/** Every branch, newest commit first. */
export const listBranches = async (repo: RepoContext): Promise<BranchSummary[]> => {
  const base = await baseRefOf(repo);
  const refs = ["refs/heads", "refs/remotes/origin"];
  // `ahead-behind` (git 2.41+) counts every branch against the base in one pass.
  let r = await exec(
    ["git", "for-each-ref", `--format=${[...FIELDS, `%(ahead-behind:${base})`].join(SEP)}`, ...refs],
    repo.root,
  );
  const withCounts = r.code === 0;
  if (!withCounts) r = await exec(["git", "for-each-ref", `--format=${FIELDS.join(SEP)}`, ...refs], repo.root);
  if (r.code !== 0) throw new Error(`git for-each-ref failed: ${r.stderr}`);
  const raw: RawRef[] = r.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [ref = "", sha = "", date = "", author = "", subject = "", upstream = "", track = "", head = "", ab = ""] =
        line.split(SEP);
      const [ahead, behind] = withCounts ? ab.split(" ").map(Number) : [];
      return {
        ref,
        name: ref.replace(/^refs\/heads\//, "").replace(/^refs\/remotes\/origin\//, ""),
        current: head === "*",
        sha,
        date,
        author,
        subject,
        upstream: upstream || null,
        ...parseTrack(track),
        ahead: ahead ?? null,
        behind: behind ?? null,
      };
    })
    .filter((b) => b.ref !== "refs/remotes/origin/HEAD");

  const worktrees = await worktreesByBranch(repo);
  const byName = new Map<string, BranchSummary>();
  // Locals first, so a branch that is both keeps its local commit and counts.
  for (const b of [
    ...raw.filter((x) => x.ref.startsWith("refs/heads/")),
    ...raw.filter((x) => !x.ref.startsWith("refs/heads/")),
  ]) {
    const isLocal = b.ref.startsWith("refs/heads/");
    const seen = byName.get(b.name);
    if (seen) {
      seen.remote = true;
      continue;
    }
    const { ref: _ref, ...rest } = b;
    byName.set(b.name, {
      ...rest,
      local: isLocal,
      remote: !isLocal,
      worktree: isLocal ? (worktrees.get(b.name) ?? null) : null,
    });
  }
  return [...byName.values()].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
};

/** The git ref to read a branch at: the local one when there is one. */
export const branchRef = (b: BranchSummary): string => (b.local ? b.name : `origin/${b.name}`);

export type BranchDetails = {
  base: string;
  commits: { sha: string; subject: string; author: string; date: string }[];
  /** Files changed vs the base (name-status lines, e.g. `M\tsrc/a.ts`). */
  files: string[];
  shortstat: string;
  lastMessage: string;
};

const COMMITS_SHOWN = 50;
const FILES_SHOWN = 80;

/** What the pane shows for one branch: its commits not on the base, files changed, last commit message. */
export const branchDetails = async (repo: RepoContext, b: BranchSummary): Promise<BranchDetails> => {
  const base = await baseRefOf(repo);
  const ref = branchRef(b);
  const [log, names, stat, msg] = await Promise.all([
    exec(["git", "log", `-n${COMMITS_SHOWN}`, `--format=%h${SEP}%s${SEP}%an${SEP}%cI`, `${base}..${ref}`], repo.root),
    exec(["git", "diff", "--name-status", `${base}...${ref}`], repo.root),
    exec(["git", "diff", "--shortstat", `${base}...${ref}`], repo.root),
    exec(["git", "log", "-1", "--format=%B", ref], repo.root),
  ]);
  return {
    base,
    commits: log.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [sha = "", subject = "", author = "", date = ""] = line.split(SEP);
        return { sha, subject, author, date };
      }),
    files: names.stdout
      .split("\n")
      .filter(Boolean)
      .slice(0, FILES_SHOWN + 1),
    shortstat: stat.stdout.trim(),
    lastMessage: msg.stdout.trim(),
  };
};

export const BRANCH_FILES_SHOWN = FILES_SHOWN;
