// Drafts: findings that survived a run, kept under <home>/finder/drafts until
// the user opens them as issues or rejects them. Each is a record
// (`<id>.json`) and the markdown that would be opened (`<id>.md`, `# title`
// then the body), which the user may edit. Rejected and opened ones stay:
// they are what the next run is told not to report again.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RepoContext } from "../repo";
import type { Finding, Lens, Severity } from "./finding";
import { draftMarkdown, fingerprint, splitDraft } from "./finding";

export type DraftStatus = "pending" | "opened" | "rejected";

export type Draft = {
  id: number;
  title: string;
  lens: Lens;
  severity: Severity;
  where: string[];
  /** A security problem: opening it in public needs the user to say so. */
  private: boolean;
  /** A sceptic session confirmed it (a failing check counts: the command is the proof). */
  checked: boolean;
  status: DraftStatus;
  fingerprint: string;
  /** The run it came from, and the finding's name in it: collecting twice adds nothing. */
  run: string;
  source: string;
  createdAt: string;
  /** Set once it is opened or rejected. */
  decidedAt: string | null;
  issue: { number: number; url: string } | null;
  rejectedNote: string | null;
};

export const finderDir = (repo: RepoContext): string => join(repo.home, "finder");
const draftsDir = (repo: RepoContext): string => join(finderDir(repo), "drafts");
const recordFile = (repo: RepoContext, id: number): string => join(draftsDir(repo), `${id}.json`);

/** The markdown that is opened as the issue. */
export const draftFile = (repo: RepoContext, id: number): string => join(draftsDir(repo), `${id}.md`);

const writeAtomic = (file: string, text: string): void => {
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
};

const writeRecord = (repo: RepoContext, draft: Draft): void =>
  writeAtomic(recordFile(repo, draft.id), `${JSON.stringify(draft, null, 2)}\n`);

/** What would be opened right now: the file as the user left it. Null when it lost its title or body. */
export const draftContent = (repo: RepoContext, id: number): { title: string; body: string } | null => {
  const file = draftFile(repo, id);
  return existsSync(file) ? splitDraft(readFileSync(file, "utf8")) : null;
};

/** Every draft, oldest first. A pending one shows the title its file has now. */
export const readDrafts = (repo: RepoContext): Draft[] => {
  const dir = draftsDir(repo);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^\d+\.json$/.test(name))
    .flatMap((name): Draft[] => {
      try {
        const draft = JSON.parse(readFileSync(join(dir, name), "utf8")) as Draft;
        const title = draft.status === "pending" ? draftContent(repo, draft.id)?.title : null;
        return [title ? { ...draft, title } : draft];
      } catch {
        return [];
      }
    })
    .sort((a, b) => a.id - b.id);
};

export const getDraft = (repo: RepoContext, id: number): Draft => {
  const draft = readDrafts(repo).find((d) => d.id === id);
  if (!draft) throw new Error(`no draft ${id} — \`issues drafts --all\` lists them`);
  return draft;
};

export const pendingDrafts = (repo: RepoContext): Draft[] => readDrafts(repo).filter((d) => d.status === "pending");

/** How long a failing check that was opened as an issue keeps the same check from being reported again. */
export const OPENED_CHECK_KNOWN_MS = 14 * 24 * 3_600_000;

/**
 * A check's fingerprint is its command, so "already opened" cannot last for
 * ever: the same command failing months later, for another reason, is news.
 * A rejected one stays known (the user said this failure is not an issue).
 */
const isOldOpenedCheck = (d: Draft, now: number): boolean =>
  d.lens === "checks" && d.status === "opened" && now - Date.parse(d.decidedAt ?? d.createdAt) > OPENED_CHECK_KNOWN_MS;

/** Fingerprints of everything already reported: pending, opened and rejected alike. `exceptRun` leaves that run's own out. */
export const knownFingerprints = (repo: RepoContext, exceptRun?: string, now: number = Date.now()): Set<string> =>
  new Set(
    readDrafts(repo)
      .filter((d) => d.run !== exceptRun && !isOldOpenedCheck(d, now))
      .map((d) => d.fingerprint),
  );

/** Adds the run's surviving findings as drafts and returns them. One already added from the same run and name is returned as it is. */
export const addDrafts = (
  repo: RepoContext,
  run: string,
  findings: Finding[],
  /** Whether a sceptic confirmed it: for all of them, or per finding. A failing check always counts. */
  confirmed: boolean | ((f: Finding) => boolean),
): Draft[] => {
  mkdirSync(draftsDir(repo), { recursive: true });
  const existing = readDrafts(repo);
  const have = new Map(existing.map((d) => [d.source, d]));
  let next = existing.reduce((max, d) => Math.max(max, d.id), 0) + 1;
  const added: Draft[] = [];
  for (const f of findings) {
    const source = `${run}/${f.name}`;
    const before = have.get(source);
    if (before) {
      added.push(before);
      continue;
    }
    const draft: Draft = {
      id: next++,
      title: f.title,
      lens: f.lens,
      severity: f.severity,
      where: f.where,
      private: f.private,
      checked: f.lens === "checks" || (typeof confirmed === "function" ? confirmed(f) : confirmed),
      status: "pending",
      fingerprint: fingerprint(f),
      run,
      source,
      createdAt: new Date().toISOString(),
      decidedAt: null,
      issue: null,
      rejectedNote: null,
    };
    // The markdown first: a record without its file would be a draft nobody can read.
    writeAtomic(draftFile(repo, draft.id), draftMarkdown(f));
    writeRecord(repo, draft);
    added.push(draft);
  }
  return added;
};

export const markRejected = (repo: RepoContext, draft: Draft, note: string): Draft => {
  const next: Draft = {
    ...draft,
    status: "rejected",
    rejectedNote: note.replace(/\s+/g, " ").trim() || null,
    decidedAt: new Date().toISOString(),
  };
  writeRecord(repo, next);
  return next;
};

export const markOpened = (repo: RepoContext, draft: Draft, issue: { number: number; url: string } | null): Draft => {
  const next: Draft = { ...draft, status: "opened", issue, decidedAt: new Date().toISOString() };
  writeRecord(repo, next);
  return next;
};

export type AcceptRate = { opened: number; rejected: number };

/** How the user has judged drafts so far, in all and per lens: what tells whether a run is worth its cost. */
export const acceptRates = (drafts: Draft[]): { all: AcceptRate; byLens: Partial<Record<Lens, AcceptRate>> } => {
  const all: AcceptRate = { opened: 0, rejected: 0 };
  const byLens: Partial<Record<Lens, AcceptRate>> = {};
  for (const d of drafts) {
    if (d.status === "pending") continue;
    const lens = byLens[d.lens] ?? { opened: 0, rejected: 0 };
    byLens[d.lens] = lens;
    all[d.status] += 1;
    lens[d.status] += 1;
  }
  return { all, byLens };
};

const KNOWN_ISSUES = 300;
const KNOWN_DRAFTS = 200;

type KnownInputs = {
  /** Open issues on GitHub; null when they could not be listed. */
  issues: { number: number; title: string }[] | null;
  drafts: Draft[];
};

/**
 * What a run is told not to report again, as the file a session reads: open
 * issues, drafts waiting for the user, and findings the user rejected (with
 * why, so the same idea in other words is recognised too).
 */
export const knownList = ({ issues, drafts }: KnownInputs): string => {
  const line = (d: Draft): string =>
    `- draft ${d.id}: ${d.title}${d.where[0] ? ` (${d.where[0]})` : ""}${d.rejectedNote ? ` — rejected because: ${d.rejectedNote}` : ""}`;
  const of = (status: DraftStatus): Draft[] => drafts.filter((d) => d.status === status).slice(-KNOWN_DRAFTS);
  const section = (title: string, lines: string[], empty: string): string[] => [
    `## ${title}`,
    "",
    ...(lines.length > 0 ? lines : [empty]),
    "",
  ];
  return [
    "# Already known: do not report these again",
    "",
    ...section(
      "Open issues on GitHub",
      (issues ?? []).slice(0, KNOWN_ISSUES).map((i) => `- #${i.number}: ${i.title}`),
      issues === null ? "(could not be listed: check with `gh issue list` yourself)" : "(none)",
    ),
    ...section("Drafts waiting for the user", of("pending").map(line), "(none)"),
    ...section("Rejected by the user", of("rejected").map(line), "(none)"),
    ...section(
      "Opened as issues from earlier drafts",
      of("opened").map((d) => `${line(d)}${d.issue ? ` — #${d.issue.number}` : ""}`),
      "(none)",
    ),
  ].join("\n");
};
