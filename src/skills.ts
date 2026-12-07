import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RepoContext } from "./repo";

export type SkillSource = "built-in" | "repo" | "global";

export type Skill = {
  name: string;
  description: string;
  source: SkillSource;
};

export const BUILT_IN_SKILLS: Skill[] = [
  { name: "fix", description: "Reproduce, fix at the root cause, test, commit", source: "built-in" },
  { name: "investigate", description: "Find the root cause and write it up — no code changes", source: "built-in" },
];

const frontmatterField = (text: string, field: string): string | null => {
  const block = /^---\n([\s\S]*?)\n---/.exec(text)?.[1];
  if (!block) return null;
  const line = new RegExp(`^${field}:\\s*(.*)$`, "m").exec(block)?.[1];
  return line ? line.replace(/^["']|["']$/g, "").trim() : null;
};

const skillsIn = (dir: string, source: SkillSource): Skill[] => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .flatMap((e) => {
      const file = join(dir, e.name, "SKILL.md");
      if (!existsSync(file)) return [];
      const text = readFileSync(file, "utf8");
      return [
        {
          name: frontmatterField(text, "name") ?? e.name,
          description: frontmatterField(text, "description") ?? "",
          source,
        },
      ];
    });
};

/** Built-ins first, then the repo's skills, then global ones the repo doesn't already have. */
export const listSkills = (repo: RepoContext): Skill[] => {
  const repoSkills = skillsIn(join(repo.root, ".claude", "skills"), "repo");
  const taken = new Set(repoSkills.map((s) => s.name));
  const globalSkills = skillsIn(join(homedir(), ".claude", "skills"), "global").filter((s) => !taken.has(s.name));
  // pr-review runs on pull requests (PRs tab), not on issues.
  return [...BUILT_IN_SKILLS, ...repoSkills, ...globalSkills].filter((s) => s.name !== "pr-review");
};
