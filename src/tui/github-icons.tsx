// GitHub's own state icons (Octicons) and colours, so a PR or an issue reads
// the way it does on github.com: green open, purple merged, red closed, grey
// draft. The glyphs come from a Nerd Font; set ISSUE_RUNNER_ICONS=plain when
// the terminal's font has none, and plain Unicode shapes stand in.
import { Text } from "ink";
import type { ReactElement } from "react";

export type PrIconState = "open" | "draft" | "merged" | "closed";

export type IssueIconState = "open" | "closed";

type IconSet = {
  pr: Record<PrIconState, string>;
  issue: Record<IssueIconState, string>;
  terminal: string;
  branch: string;
};

const NERD: IconSet = {
  pr: { open: "\u{f407}", draft: "\u{f4dd}", merged: "\u{f419}", closed: "\u{f4dc}" },
  issue: { open: "\u{f41b}", closed: "\u{f41d}" },
  terminal: "\u{f489}",
  branch: "\u{f418}",
};

const PLAIN: IconSet = {
  pr: { open: "⇅", draft: "◌", merged: "⇉", closed: "⊘" },
  issue: { open: "◉", closed: "✓" },
  terminal: "▸",
  branch: "⑂",
};

const icons: IconSet = process.env.ISSUE_RUNNER_ICONS === "plain" ? PLAIN : NERD;

/** GitHub's dark-theme state colours. */
export const GITHUB_COLOR = {
  open: "#3FB950",
  draft: "#8B949E",
  merged: "#A371F7",
  closed: "#F85149",
} as const;

export const PR_STATE_COLOR: Record<PrIconState, string> = GITHUB_COLOR;

export const ISSUE_STATE_COLOR: Record<IssueIconState, string> = {
  open: GITHUB_COLOR.open,
  closed: GITHUB_COLOR.merged,
};

export const prIconState = (pr: { state: "OPEN" | "MERGED" | "CLOSED"; isDraft: boolean }): PrIconState =>
  pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : pr.isDraft ? "draft" : "open";

export const terminalGlyph = (): string => icons.terminal;

export const branchGlyph = (): string => icons.branch;

export const PrIcon = ({ state }: { state: PrIconState }): ReactElement => (
  <Text color={PR_STATE_COLOR[state]}>{icons.pr[state]}</Text>
);

export const IssueIcon = ({ state = "open" }: { state?: IssueIconState }): ReactElement => (
  <Text color={ISSUE_STATE_COLOR[state]}>{icons.issue[state]}</Text>
);
