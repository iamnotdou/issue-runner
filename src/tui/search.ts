// Issue search (`f` or `/` on the Issues tab). The query is split into words
// and every word must match somewhere (AND). Each word is scored where it fits
// best — the issue number, the title, a label, the author, the description —
// and how well: a whole word beats the start of a word, which beats the middle
// of one, which beats a fuzzy match (its letters in order, e.g. "rcnct" →
// "reconnect"). Results are sorted by score; matches in the title and labels
// come back as ranges to highlight. Case, accents and Turkish ı/İ don't matter.

export type Range = { start: number; end: number };

export type SearchableIssue = {
  number: number;
  title: string;
  body: string;
  author: { login: string };
  labels: { name: string }[];
};

export type IssueMatch = {
  score: number;
  title: Range[];
  /** Label name → its matched ranges. */
  labels: Record<string, Range[]>;
  /** Some word matched only in the description (not shown in the row). */
  inBody: boolean;
};

const FIELD_WEIGHT = { title: 3, label: 2, author: 1.5, body: 1 } as const;

const KIND_SCORE = { word: 4, prefix: 3, substring: 2, fuzzy: 1 } as const;

/** One character folded for comparison; one in, one out, so indexes stay aligned with the original. */
const foldChar = (c: string): string => {
  if (c === "ı" || c === "İ" || c === "I") return "i";
  return c.toLowerCase().normalize("NFD")[0] ?? c;
};

export const fold = (s: string): string => Array.from(s, foldChar).join("");

const isWordChar = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c);

type TokenHit = { kind: keyof typeof KIND_SCORE; ranges: Range[] };

/** Every occurrence of `token` in `text` (both folded), best kind first. */
const substringHit = (text: string, token: string): TokenHit | null => {
  const ranges: Range[] = [];
  let kind: TokenHit["kind"] = "substring";
  for (let i = text.indexOf(token); i >= 0; i = text.indexOf(token, i + 1)) {
    ranges.push({ start: i, end: i + token.length });
    const startsWord = !isWordChar(text[i - 1]);
    const endsWord = !isWordChar(text[i + token.length]);
    if (startsWord && endsWord) kind = "word";
    else if (startsWord && kind !== "word") kind = "prefix";
  }
  return ranges.length > 0 ? { kind, ranges } : null;
};

/**
 * The token's letters in order, starting at the start of a word, spread over
 * at most three times its length — tight enough that random letters don't
 * match everything.
 */
const fuzzyHit = (text: string, token: string): TokenHit | null => {
  if (token.length < 3) return null;
  for (let start = text.indexOf(token[0] ?? ""); start >= 0; start = text.indexOf(token[0] ?? "", start + 1)) {
    if (isWordChar(text[start - 1])) continue;
    const ranges: Range[] = [];
    let at = start;
    for (const c of token) {
      const i = text.indexOf(c, at);
      if (i < 0 || i - start >= token.length * 3) break;
      const last = ranges[ranges.length - 1];
      if (last && last.end === i) last.end = i + 1;
      else ranges.push({ start: i, end: i + 1 });
      at = i + 1;
    }
    const matched = ranges.reduce((n, r) => n + r.end - r.start, 0);
    if (matched === token.length) return { kind: "fuzzy", ranges };
  }
  return null;
};

const hitIn = (text: string, token: string, fuzzy: boolean): TokenHit | null =>
  substringHit(text, token) ?? (fuzzy ? fuzzyHit(text, token) : null);

const mergeRanges = (ranges: Range[]): Range[] => {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const out: Range[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
};

export const queryTokens = (query: string): string[] => fold(query).split(/\s+/).filter(Boolean);

/** How `issue` matches `query`, or null when some word matches nowhere. */
export const matchIssue = (issue: SearchableIssue, query: string): IssueMatch | null => {
  const tokens = queryTokens(query);
  const match: IssueMatch = { score: 0, title: [], labels: {}, inBody: false };
  if (tokens.length === 0) return match;
  const title = fold(issue.title);
  const labels = issue.labels.map((l) => ({ name: l.name, folded: fold(l.name) }));
  const author = fold(issue.author.login);
  const body = fold(issue.body ?? "");
  for (const raw of tokens) {
    const number = /^#?(\d+)$/.exec(raw)?.[1];
    if (number && String(issue.number).startsWith(number)) {
      match.score += String(issue.number) === number ? 20 : 10;
      continue;
    }
    const token = raw.replace(/^#/, "");
    if (!token) continue;
    let best = 0;
    const titleHit = hitIn(title, token, true);
    if (titleHit) {
      best = Math.max(best, KIND_SCORE[titleHit.kind] * FIELD_WEIGHT.title);
      match.title.push(...titleHit.ranges);
    }
    for (const l of labels) {
      const hit = hitIn(l.folded, token, true);
      if (!hit) continue;
      best = Math.max(best, KIND_SCORE[hit.kind] * FIELD_WEIGHT.label);
      match.labels[l.name] = [...(match.labels[l.name] ?? []), ...hit.ranges];
    }
    const authorHit = hitIn(author, token, false);
    if (authorHit) best = Math.max(best, KIND_SCORE[authorHit.kind] * FIELD_WEIGHT.author);
    if (best === 0) {
      // The description is long: only real substrings count there, no fuzzy.
      const bodyHit = substringHit(body, token);
      if (!bodyHit) return null;
      best = KIND_SCORE[bodyHit.kind] * FIELD_WEIGHT.body;
      match.inBody = true;
    }
    match.score += best;
  }
  match.title = mergeRanges(match.title);
  for (const name of Object.keys(match.labels)) match.labels[name] = mergeRanges(match.labels[name] ?? []);
  return match;
};

/** The issues that match, best first (ties keep their order). Empty query: all, unchanged. */
export const searchIssues = <TIssue extends SearchableIssue>(
  issues: TIssue[],
  query: string,
): { issue: TIssue; match: IssueMatch }[] => {
  const all = issues.map((issue, i) => ({ issue, i, match: matchIssue(issue, query) }));
  const hits = all.filter((h): h is { issue: TIssue; i: number; match: IssueMatch } => h.match !== null);
  if (queryTokens(query).length > 0) hits.sort((a, b) => b.match.score - a.match.score || a.i - b.i);
  return hits.map(({ issue, match }) => ({ issue, match }));
};

/**
 * A plain text (a branch name) against the query: every word must match in
 * one of `texts`; returns the score and the ranges in the first text, or null.
 */
export const matchText = (texts: string[], query: string): { score: number; ranges: Range[] } | null => {
  const tokens = queryTokens(query);
  const folded = texts.map(fold);
  const ranges: Range[] = [];
  let score = 0;
  for (const token of tokens) {
    let best = 0;
    folded.forEach((text, i) => {
      const hit = hitIn(text, token, i === 0);
      if (!hit) return;
      // The first text (the name) counts most, the rest (author, subject) half.
      best = Math.max(best, KIND_SCORE[hit.kind] * (i === 0 ? 2 : 1));
      if (i === 0) ranges.push(...hit.ranges);
    });
    if (best === 0) return null;
    score += best;
  }
  return { score, ranges: mergeRanges(ranges) };
};
