// Label-triggered start (config `startLabel`, or `issues watch --label`):
// an open issue that carries the label is started like one picked in the
// dashboard. Only reads GitHub: no label or comment is ever written back, and
// what was started is remembered in `label-started.json` under the repo's home.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logEvent } from "./events";
import { listLabelledIssues } from "./github";
import { startIssue } from "./launch";
import type { RepoContext } from "./repo";
import { listSkills } from "./skills";
import { readState } from "./state";

export type Labelled = { number: number; labels: string[] };
export type LabelStart = { number: number; skill: string };

/**
 * Which labelled issues to start, and which are dealt with from now on. An
 * issue is started once per labelling: one that already has a session (or
 * waits for one), or was started and then discarded, is left alone until the
 * label is taken off and put on again. The skill is the first of its labels
 * that `labelSkills` names, else `fix`.
 */
export const planLabelStarts = (
  labelled: Labelled[],
  started: ReadonlySet<number>,
  handled: readonly number[],
  labelSkills: Record<string, string> = {},
): { start: LabelStart[]; handled: number[] } => {
  const before = new Set(handled);
  // Own keys with a string only: a label called `constructor` is not a mapping.
  const skillOf = (label: string): string | undefined => {
    const skill = Object.hasOwn(labelSkills, label) ? labelSkills[label] : undefined;
    return typeof skill === "string" && skill ? skill : undefined;
  };
  const start = labelled
    .filter((i) => !started.has(i.number) && !before.has(i.number))
    .map((i) => ({ number: i.number, skill: i.labels.map(skillOf).find(Boolean) ?? "fix" }));
  // Only issues that still carry the label stay handled: re-labelling starts one again.
  return { start, handled: labelled.map((i) => i.number).sort((a, b) => a - b) };
};

const handledFile = (repo: RepoContext): string => join(repo.home, "label-started.json");

const readHandled = (repo: RepoContext): number[] => {
  try {
    const list = JSON.parse(readFileSync(handledFile(repo), "utf8")) as unknown;
    return Array.isArray(list) ? list.filter((n): n is number => Number.isInteger(n)) : [];
  } catch {
    return [];
  }
};

/** The last problem said per issue (0: the listing itself), so a failure that repeats every pass is logged once. */
const said = new Map<string, string>();

const sayOnce = (repo: RepoContext, issue: number, text: string): void => {
  const key = `${repo.slug}#${issue}`;
  if (said.get(key) === text) return;
  said.set(key, text);
  logEvent(repo, { kind: "problem", ...(issue ? { issue } : {}), text });
};

/** One pass: starts what the label asks for. Does nothing without a `startLabel`. */
export const startLabelled = async (repo: RepoContext): Promise<void> => {
  const label = repo.config.startLabel;
  if (!label) return;
  let listed: Awaited<ReturnType<typeof listLabelledIssues>>;
  try {
    listed = await listLabelledIssues(repo, label);
    said.delete(`${repo.slug}#0`);
  } catch (e: unknown) {
    sayOnce(repo, 0, `label "${label}": could not list issues — ${e instanceof Error ? e.message : String(e)}`);
    return;
  }
  const labelled = listed.map((i) => ({ number: i.number, labels: i.labels.map((l) => l.name) }));
  // Started means it has, or waits for, a session. One that is only tracked (a start that failed
  // half way, or `issues add`) is still to be started.
  const started = new Set(
    Object.values(readState(repo).issues)
      .filter((i) => i.fixerSessionId || i.pendingSkill || i.status !== "queued")
      .map((i) => i.number),
  );
  const plan = planLabelStarts(labelled, started, readHandled(repo), repo.config.labelSkills);
  const skills = listSkills(repo);
  const failed = new Set<number>();
  for (const { number, skill: name } of plan.start) {
    const skill = skills.find((s) => s.name === name);
    try {
      if (!skill) throw new Error(`unknown skill "${name}" (config labelSkills)`);
      await startIssue(repo, number, skill);
      said.delete(`${repo.slug}#${number}`);
    } catch (e: unknown) {
      // Not handled yet: the next pass tries again, and says so only if the reason changed.
      failed.add(number);
      sayOnce(repo, number, `label "${label}": could not start — ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const handled = plan.handled.filter((n) => !failed.has(n));
  if (!existsSync(handledFile(repo)) || JSON.stringify(handled) !== JSON.stringify(readHandled(repo))) {
    writeFileSync(handledFile(repo), `${JSON.stringify(handled)}\n`);
  }
};
