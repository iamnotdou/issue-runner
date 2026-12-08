// What a finder session hands back, and what the engine does with it before
// anything becomes a draft. Pure: the format a session writes
// (docs/session-protocol.md), the sceptic's verdict line, and the choice of
// which findings survive.
import type { BaselineResult } from "../baseline";

export const LENSES = ["bugs", "checks", "tests", "todos", "docs"] as const;
export type Lens = (typeof LENSES)[number];
export const DEFAULT_LENSES: Lens[] = ["bugs", "checks"];

export const SEVERITIES = ["high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const isLens = (name: string): name is Lens => (LENSES as readonly string[]).includes(name);

export type Finding = {
  /** The file's name without `.md`, or `check-<n>` for a failing check. */
  name: string;
  title: string;
  lens: Lens;
  severity: Severity;
  /** `path:line` places, the first one the main one. */
  where: string[];
  evidence: string;
  /** A security problem: not to be opened in public without the user saying so. */
  private: boolean;
  body: string;
};

export type ParsedFinding = { ok: true; finding: Finding } | { ok: false; reason: string };

const HEADER = /^(title|lens|severity|where|evidence|private):\s*(.*)$/i;

/**
 * Whether the finding is a security one. It fails closed: anything but a
 * plain `no` counts as yes (`yes (exploitable)`, `Yes.`), and so does a
 * `private: yes` line that ended up below the `---` line, because a wrong
 * "no" here would let a vulnerability be opened in public.
 */
const isPrivate = (value: string | undefined, text: string): boolean => {
  const said = (value ?? "").replace(/[`*"'.]/g, "").trim();
  if (said !== "" && !/^(no|false)$/i.test(said)) return true;
  return /^private:\s*[`*"']?(yes|true)\b/im.test(text);
};

/**
 * One finding file: `key: value` lines (title, lens, severity, where,
 * evidence, private), a `---` line, then the issue body. A finding without a
 * place in the code or without evidence is refused: that is the rule that
 * keeps guesses out of the drafts.
 */
export const parseFinding = (name: string, text: string): ParsedFinding => {
  const all = text.replace(/\r\n/g, "\n").split("\n");
  // Written as front matter (a `---` line above the header too): the first one is only an opening.
  const first = all.findIndex((l) => l.trim() !== "");
  const lines = all[first]?.trim() === "---" ? all.slice(first + 1) : all;
  const split = lines.findIndex((l) => l.trim() === "---");
  if (split < 0) return { ok: false, reason: "no `---` line between the header and the body" };
  const fields: Record<string, string> = {};
  let last: string | null = null;
  for (const line of lines.slice(0, split)) {
    // Only the known keys start a value: `error: …` inside the evidence stays evidence.
    const m = HEADER.exec(line);
    if (m) {
      last = (m[1] as string).toLowerCase();
      fields[last] = (m[2] ?? "").trim();
    } else if ((last === "evidence" || last === "where") && line.trim()) {
      // Only these run over several lines. A stray line after any other key is not part of its value.
      fields[last] = `${fields[last]}\n${line.trim()}`.trim();
    } else if (line.trim()) last = null;
  }
  const body = lines
    .slice(split + 1)
    .join("\n")
    .trim();
  const title = (fields.title ?? "").replace(/\s+/g, " ").trim();
  if (!title) return { ok: false, reason: "no title" };
  const lens = (fields.lens ?? "").toLowerCase();
  if (!isLens(lens)) return { ok: false, reason: `unknown lens "${fields.lens ?? ""}"` };
  const severity = (fields.severity ?? "medium").toLowerCase() || "medium";
  if (!(SEVERITIES as readonly string[]).includes(severity)) {
    return { ok: false, reason: `unknown severity "${fields.severity}"` };
  }
  const where = (fields.where ?? "")
    .split(/[,\n]/)
    .map((w) => w.trim().replace(/^`|`$/g, ""))
    .filter(Boolean);
  if (!where.some((w) => /^[^\s:]+:\d+/.test(w))) return { ok: false, reason: "no `path:line` in `where`" };
  const evidence = (fields.evidence ?? "").trim();
  if (!evidence) return { ok: false, reason: "no evidence" };
  if (!body) return { ok: false, reason: "no body after the `---` line" };
  return {
    ok: true,
    finding: {
      name,
      title,
      lens,
      severity: severity as Severity,
      where,
      evidence,
      private: isPrivate(fields.private, text),
      body,
    },
  };
};

/** The words of a title, for comparing two: lower case, no punctuation. */
const words = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * Catches a finding that is word for word the one already known. Exact only:
 * the same problem worded differently is for the sceptic to recognise from
 * the known list. A failing check is the one case where this is the whole
 * answer: its fingerprint is the command.
 */
export const fingerprint = (f: Pick<Finding, "lens" | "title" | "where" | "evidence">): string =>
  f.lens === "checks"
    ? `checks:${f.evidence}`
    : `${f.lens}:${words(f.title)}|${(f.where[0] ?? "").replace(/:\d.*$/, "")}`;

export type CheckVerdict = { keep: true } | { keep: false; reason: string };

/** The sceptic's line for one finding: `KEEP`, or `DROP <reason>`. Anything else is no verdict. */
export const parseCheckVerdict = (text: string): CheckVerdict | null => {
  const line = text.trim().split("\n")[0] ?? "";
  if (/^KEEP\b/i.test(line)) return { keep: true };
  const drop = /^DROP\b[:\s-]*(.*)$/i.exec(line);
  return drop ? { keep: false, reason: (drop[1] ?? "").trim() || "no reason given" } : null;
};

const LOG_TAIL_LINES = 40;

/** Each check that fails on the base is a finding as it stands: the command failing is the evidence. */
export const checkFindings = (results: BaselineResult[], logOf: (index: number) => string | null): Finding[] =>
  results.flatMap((r, i): Finding[] => {
    if (r.passed) return [];
    const log = (logOf(i + 1) ?? "").trimEnd().split("\n").slice(-LOG_TAIL_LINES).join("\n");
    return [
      {
        name: `check-${i + 1}`,
        title: `\`${r.check}\` fails on the base branch`,
        lens: "checks",
        severity: "high",
        where: [],
        evidence: r.check,
        private: false,
        body: [
          `Running \`${r.check}\` on a clean checkout of the base branch fails.`,
          "",
          ...(log ? ["The end of its output:", "", "```", log.replaceAll("```", "'''"), "```"] : []),
        ]
          .join("\n")
          .trim(),
      },
    ];
  });

export type Dropped = {
  name: string;
  title: string;
  why: "duplicate" | "sceptic" | "no-verdict" | "cap";
  reason: string;
};

export type Selection = { keep: Finding[]; dropped: Dropped[] };

type SelectInputs = {
  findings: Finding[];
  /** Fingerprints of drafts that are pending, opened or rejected. */
  known: ReadonlySet<string>;
  /** The sceptic's verdict per finding name; null when no sceptic ran (nothing is dropped for it). */
  verdicts: Record<string, CheckVerdict | null> | null;
  max: number;
  /** The sceptic was cut short: what it had not judged yet is kept (as unchecked), not dropped. */
  keepUnjudged?: boolean;
};

const RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

/**
 * Which findings become drafts: not the ones already known, not the ones the
 * sceptic dropped or said nothing about, then the most severe first up to
 * `max`. A failing check needs no sceptic. The cap comes last, so what the
 * sceptic drops makes room for the next one.
 */
export const selectDrafts = ({ findings, known, verdicts, max, keepUnjudged = false }: SelectInputs): Selection => {
  const dropped: Dropped[] = [];
  const seen = new Set(known);
  const kept: Finding[] = [];
  for (const f of findings) {
    const print = fingerprint(f);
    const drop = (why: Dropped["why"], reason: string): void => {
      dropped.push({ name: f.name, title: f.title, why, reason });
    };
    if (seen.has(print)) {
      drop("duplicate", "already a draft, opened or rejected before");
      continue;
    }
    if (verdicts && f.lens !== "checks") {
      const verdict = verdicts[f.name] ?? null;
      if (!verdict && !keepUnjudged) {
        drop("no-verdict", "the sceptic gave no verdict");
        continue;
      }
      if (verdict && !verdict.keep) {
        drop("sceptic", verdict.reason);
        continue;
      }
    }
    seen.add(print);
    kept.push(f);
  }
  // Stable: findings of the same severity stay in the order they were written.
  const ranked = kept.map((f, i) => ({ f, i })).sort((a, b) => RANK[a.f.severity] - RANK[b.f.severity] || a.i - b.i);
  const cap = Math.max(0, max);
  for (const { f } of ranked.slice(cap)) {
    dropped.push({ name: f.name, title: f.title, why: "cap", reason: `over the limit of ${cap} drafts a run` });
  }
  return { keep: ranked.slice(0, cap).map((r) => r.f), dropped };
};

/** The markdown a draft is kept as, and what is opened as the issue: `# title`, then the body. */
export const draftMarkdown = (f: Finding): string =>
  [
    `# ${f.title}`,
    "",
    f.body,
    ...(f.where.length > 0 ? ["", "## Where", "", ...f.where.map((w) => `- \`${w}\``)] : []),
    ...(f.lens === "checks" ? [] : ["", "## Evidence", "", f.evidence]),
    "",
  ].join("\n");

/** A draft file back into what `gh issue create` takes. Null when it has no `# title` line or no body. */
export const splitDraft = (markdown: string): { title: string; body: string } | null => {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const at = lines.findIndex((l) => l.trim() !== "");
  const title = /^#\s+(.+)$/.exec(lines[at] ?? "")?.[1]?.trim();
  const body = lines
    .slice(at + 1)
    .join("\n")
    .trim();
  return title && body ? { title, body } : null;
};
