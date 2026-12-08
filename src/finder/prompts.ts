// What the finder and the sceptic are told. The judgement (what to look for)
// is built in and a repo or global skill named `find-issues` replaces it; the
// protocol (where to write, in what format) is always from here, because the
// engine parses it.
import type { RepoContext } from "../repo";
import type { Finding, Lens } from "./finding";

export const FIND_SKILL = "find-issues";

const LENS_TASK: Record<Lens, string> = {
  bugs: "**bugs**: code that does the wrong thing for an input or state it can really get: wrong results, crashes, data loss, races, unhandled errors, off-by-one, a condition that is the wrong way round. Trace the path from where the input enters. A problem you cannot reach from real use is not a finding.",
  checks:
    "**checks**: nothing for you to do. The repo's checks were run on this commit and each failing one is reported by issue-runner itself. Do not report a failing check.",
  tests:
    "**tests**: behaviour that matters and that no test covers: a branch that handles money, permissions, deletion or migration with no test reaching it. Name the untested behaviour and the test that should exist. A low coverage number is not a finding.",
  todos:
    "**todos**: TODO, FIXME, HACK and XXX comments that describe a real defect or a missing piece users would notice. Check that it is still true before reporting it. A note about style or a nice-to-have is not a finding.",
  docs: "**docs**: documentation that says something the code does not do: a command, flag, config key, default or example that is wrong today. Quote both the document and the code.",
};

type FinderPromptParams = {
  repo: RepoContext;
  headSha: string;
  lenses: Lens[];
  focus: string | null;
  max: number;
  /** A `find-issues` skill is installed: it decides what to look for. */
  skill: boolean;
};

export const buildFinderPrompt = ({ repo, headSha, lenses, focus, max, skill }: FinderPromptParams): string => {
  const looking = lenses.filter((l) => l !== "checks");
  return [
    `You are the FINDER for ${repo.slug}. You are in a clean checkout of \`${repo.defaultBranch}\` at ${headSha.slice(0, 9)}. Your job is to find real problems in this code that are worth a GitHub issue, and to write each one down as a file. You change nothing.`,
    "",
    ...(skill
      ? [
          `Use the \`${FIND_SKILL}\` skill to decide what to look for and how. Where it disagrees with the rules and the output format below, the rules and the format below win.`,
        ]
      : ["Look through these lenses, and only these:", "", ...looking.map((l) => `- ${LENS_TASK[l]}`)]),
    ...(focus ? ["", `The user asked you to look at this in particular: ${focus}`] : []),
    "",
    "Rules:",
    ...[
      "Read the repo's CLAUDE.md / AGENTS.md and README first, so you judge the code by its own conventions.",
      "Every finding needs a place in the code (`path:line`) and evidence: a command that fails, or exact steps that show the problem, that you ran or traced yourself in this checkout. If you cannot show it, do not report it.",
      "Do not report what is already known. The file at $ISSUE_RUNNER_KNOWN lists the open issues, the drafts waiting for the user and the findings the user rejected, with why. The same problem in other words is still the same problem.",
      ...(lenses.includes("checks")
        ? [
            "The repo's checks were already run on this commit: the results are in the file at $ISSUE_RUNNER_BASELINE (`pass` or `fail`, a tab, the command), when that variable is set. Failing checks are reported for you. Do not report them again.",
          ]
        : []),
      `Fewer and truer is better: report at most ${max * 2} findings, the ones you are most sure of. Reporting nothing is a fine result.`,
      "A security problem that someone could exploit gets `private: yes`, and its text stays factual: no working exploit.",
      "Never quote a secret value (a key, a token, a password, the contents of a `.env` file). Name the file and the variable instead.",
      "Do NOT edit, commit or push anything, and do not create, comment on or label anything on GitHub. You only read and report.",
    ].map((rule, i) => `${i + 1}. ${rule}`),
    "",
    "For each finding, write one file into the folder at $ISSUE_RUNNER_FINDINGS, named `<short-name>.md`, in exactly this form:",
    "",
    "```",
    "title: <one line, what is wrong, as an issue title>",
    `lens: <${looking.join(" | ") || "bugs"}>`,
    "severity: <high | medium | low>",
    "where: <path:line>, <path:line>",
    "evidence: <the command that fails, or the steps that show it>",
    "private: <yes | no>",
    "---",
    "<the issue body in markdown: what happens, what should happen, why it matters, and what a fix would touch>",
    "```",
    "",
    "A file that leaves out the title, a `path:line`, the evidence or the body is thrown away.",
    "",
    "When you are finished, write exactly one line to the file at $ISSUE_RUNNER_FIND_DONE: `DONE`, or `BLOCKED: <why>` if you could not do the work.",
  ].join("\n");
};

/** What the sceptic sees of a finding: the claim, not how the finder got there. */
export const claimOf = (f: Finding): string =>
  [
    `## ${f.name}`,
    "",
    `- title: ${f.title}`,
    `- lens: ${f.lens}`,
    `- where: ${f.where.join(", ")}`,
    `- evidence: ${f.evidence.replace(/\n/g, " ")}`,
    "",
  ].join("\n");

type ScepticPromptParams = { repo: RepoContext; headSha: string; claimsFile: string; names: string[] };

export const buildScepticPrompt = ({ repo, headSha, claimsFile, names }: ScepticPromptParams): string =>
  [
    `You are the SCEPTIC for ${repo.slug}. You are in a clean checkout of \`${repo.defaultBranch}\` at ${headSha.slice(0, 9)}. Another session claimed to have found ${names.length} problem${names.length === 1 ? "" : "s"} in this code. You did not find them and you do not trust them: your job is to try to disprove each one. Only what survives becomes a draft the user has to read.`,
    "",
    `The claims are in ${claimsFile}: for each, a name, a title, the place in the code and the evidence it gave.`,
    "",
    "For each claim:",
    "1. Open the place it names. Check that the code is what the claim says it is.",
    "2. Run the evidence: the command, or the steps. If it gives no way to check, find one yourself. If you cannot make the problem show, the claim fails.",
    "3. Ask whether it can really happen: is the path reachable, is the input possible, does something upstream already prevent it.",
    "4. Compare it with the file at $ISSUE_RUNNER_KNOWN (open issues, drafts waiting for the user, findings the user rejected and why). The same problem in other words is a duplicate.",
    "",
    "Then write one file per claim into the folder at $ISSUE_RUNNER_VERDICTS, named exactly as the claim (no extension), holding one line:",
    "",
    "- `KEEP` when you confirmed it yourself.",
    "- `DROP <reason>` when it is wrong, cannot happen, cannot be shown, or is not worth an issue.",
    "- `DROP duplicate of <#number or draft id>` when it is already known.",
    "",
    `The names are: ${names.map((n) => `\`${n}\``).join(", ")}. A claim with no file counts as dropped. When in doubt, drop it.`,
    "",
    "Do NOT edit, commit or push anything, and do not create, comment on or label anything on GitHub.",
    "",
    "When you are finished, write exactly one line to the file at $ISSUE_RUNNER_FIND_DONE: `DONE`.",
  ].join("\n");
