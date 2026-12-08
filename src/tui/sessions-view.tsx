import { Box, Text } from "ink";
import type { ReactElement } from "react";
import type { IssueCost } from "../cost";
import type { DiffStat } from "../git";
import type { SessionInfo } from "../launch";
import { PARK_LABEL } from "../park";
import { isPlanReady } from "../rules";
import type { SetupStage } from "../setup-stage";
import { elapsedOf } from "../setup-stage";
import type { TrackedIssue } from "../state";
import { theme } from "../theme";
import { shortTokens, shortUsd, totalTokens } from "../usage";
import { ChangesText, LiveBadge, PrBadge, VerifyBadge } from "./badges";
import { ageOf, StatusBadge } from "./issue-row";
import type { DocLine } from "./markdown-lines";
import type { DocSection } from "./scroll-pane";
import { sectionsDoc, slot, titleRows } from "./scroll-pane";

const COLS = { num: 5, status: 12, skill: 11, session: 8, verify: 10, changes: 15, pr: 15, age: 4 };

/** `◔ setup` in the status column while the fixer is still setting up. */
const SetupBadge = (): ReactElement => <Text color={theme.inProgress}>◔ setup</Text>;

/** `bun install · 42s`: the step that is running and how long it has taken. */
export const SetupStageText = ({ setup, now }: { setup: SetupStage; now: number }): ReactElement => (
  <Text color={theme.inProgress}>
    {setup.stage} <Text color={theme.tertiary}>· {elapsedOf(setup.since, now)}</Text>
  </Text>
);

export const SessionsHeaderRow = ({ wide }: { wide: boolean }): ReactElement => (
  <Box paddingX={1} gap={1}>
    <Box width={1} flexShrink={0} />
    <Box width={COLS.num} flexShrink={0}>
      <Text color={theme.quaternary}>ISSUE</Text>
    </Box>
    <Box width={COLS.status} flexShrink={0}>
      <Text color={theme.quaternary}>STATUS</Text>
    </Box>
    {wide && (
      <Box width={COLS.skill} flexShrink={0}>
        <Text color={theme.quaternary}>SKILL</Text>
      </Box>
    )}
    <Box width={COLS.session} flexShrink={0}>
      <Text color={theme.quaternary}>SESSION</Text>
    </Box>
    <Box width={COLS.verify} flexShrink={0}>
      <Text color={theme.quaternary}>VERIFY</Text>
    </Box>
    {wide && (
      <Box width={COLS.changes} flexShrink={0}>
        <Text color={theme.quaternary}>CHANGES</Text>
      </Box>
    )}
    <Box width={COLS.pr} flexShrink={0}>
      <Text color={theme.quaternary}>PR</Text>
    </Box>
    <Box flexGrow={1} minWidth={10}>
      <Text color={theme.quaternary}>TITLE</Text>
    </Box>
  </Box>
);

type SessionRowProps = {
  issue: TrackedIssue;
  info: SessionInfo | undefined;
  stat: DiffStat | null | undefined;
  active: boolean;
  wide: boolean;
  now: number;
};

export const SessionRow = ({ issue, info, stat, active, wide, now }: SessionRowProps): ReactElement => {
  const dim = issue.settledAt !== null;
  return (
    <Box backgroundColor={active ? theme.rowSelected : undefined} paddingX={1} gap={1}>
      <Box width={1} flexShrink={0}>
        <Text color={theme.accentBright}>{active ? "▍" : " "}</Text>
      </Box>
      <Box width={COLS.num} flexShrink={0}>
        <Text color={theme.tertiary}>#{issue.number}</Text>
      </Box>
      <Box width={COLS.status} flexShrink={0}>
        {info?.setup ? (
          <SetupBadge />
        ) : issue.pendingSkill && issue.status === "queued" ? (
          <Text color={theme.todo}>○ waiting</Text>
        ) : (
          <StatusBadge status={issue.status} note={issue.note} />
        )}
      </Box>
      {wide && (
        <Box width={COLS.skill} flexShrink={0}>
          <Text color={theme.secondary} wrap="truncate-end">
            {issue.skill ?? issue.pendingSkill ?? "-"}
          </Text>
        </Box>
      )}
      <Box width={COLS.session} flexShrink={0}>
        <LiveBadge liveness={info?.fixer} />
      </Box>
      <Box width={COLS.verify} flexShrink={0}>
        <VerifyBadge issue={issue} verifier={info?.verifier} />
      </Box>
      {wide && (
        <Box width={COLS.changes} flexShrink={0}>
          <ChangesText stat={stat} />
        </Box>
      )}
      <Box width={COLS.pr} flexShrink={0}>
        <PrBadge pr={issue.pr} />
      </Box>
      <Box flexGrow={1} flexShrink={1} minWidth={10}>
        <Text color={dim ? theme.tertiary : active ? theme.text : theme.todo} wrap="truncate-end">
          {info?.setup ? (
            <Text>
              <SetupStageText setup={info.setup} now={now} /> ·{" "}
            </Text>
          ) : issue.note ? (
            <Text color={theme.high}>{issue.note} · </Text>
          ) : null}
          {issue.title}
        </Text>
      </Box>
      <Box width={COLS.age} flexShrink={0} justifyContent="flex-end">
        <Text color={theme.tertiary}>{ageOf(issue.updatedAt, now)}</Text>
      </Box>
    </Box>
  );
};

type SessionHeaderParams = {
  issue: TrackedIssue;
  /** One-line blind-review state, when the issue has a review (src/review). */
  reviewLine?: ReactElement | null;
  info: SessionInfo | undefined;
  stat: DiffStat | null | undefined;
  /** What the issue's sessions have used so far (src/cost.ts). */
  cost?: IssueCost | null;
  width: number;
};

/** Fixed rows above the Sessions pane's doc — one element per row. */
export const sessionHeader = ({ issue, info, stat, cost, width, reviewLine }: SessionHeaderParams): ReactElement[] => {
  const rows: ReactElement[] = [
    <Box gap={1}>
      <Text color={theme.tertiary}>#{issue.number}</Text>
      <StatusBadge status={issue.status} note={issue.note} />
      {issue.skill && <Text color={theme.secondary}>· {issue.skill}</Text>}
      {issue.round > 0 && <Text color={theme.tertiary}>· round {issue.round}</Text>}
      {isPlanReady(issue) && <Text color={theme.inReview}>· plan ready (A approves)</Text>}
      {issue.parked && <Text color={theme.high}>· parked: {PARK_LABEL[issue.parked.code]} (l releases)</Text>}
      {issue.settledAt && <Text color={theme.tertiary}>· settled</Text>}
    </Box>,
    ...titleRows(issue.title, width),
    <Box gap={2}>
      <LiveBadge liveness={info?.fixer} label="fixer" />
      <LiveBadge liveness={info?.verifier} label="verifier" />
      <VerifyBadge issue={issue} verifier={info?.verifier} />
      {info?.setup && <SetupStageText setup={info.setup} now={Date.now()} />}
    </Box>,
    <Box gap={2}>
      <Text color={theme.tertiary}>{issue.branch}</Text>
      <ChangesText stat={stat} />
      <Text color={theme.tertiary}>{stat ? `${stat.files} files` : ""}</Text>
      {cost && totalTokens(cost.total.tokens) > 0 && (
        <Text color={theme.tertiary} wrap="truncate-end">
          ≈ {shortUsd(cost.total.usd)}
          {cost.total.unpriced.length > 0 ? "+" : ""} · {shortTokens(totalTokens(cost.total.tokens))} tokens
          {cost.steps.length > 1 &&
            ` (${cost.steps.map((s) => `${s.role === "fixer" ? "fixer" : `verifier r${s.round}`} ${shortUsd(s.cost.usd)}`).join(", ")})`}
        </Text>
      )}
    </Box>,
    <Box gap={1}>
      <Text color={theme.tertiary}>PR</Text>
      <PrBadge pr={issue.pr} />
      {issue.pr && (
        <Text color={theme.quaternary} wrap="truncate-end">
          {issue.pr.url}
        </Text>
      )}
    </Box>,
  ];
  // Fixed slots: the blind-review row and the note keep their place when absent.
  rows.push(
    slot(reviewLine),
    slot(
      issue.note && (
        <Text color={theme.high} wrap="truncate-end">
          {issue.note}
        </Text>
      ),
    ),
  );
  return rows;
};

type BuildSessionDocParams = {
  /** Blind-review sections, shown first (src/review). */
  reviewSections?: DocSection[];
  /** The end of setup.log, while setup runs or after it failed; null hides it. */
  setupLog?: string | null;
  verifyReport: string | null;
  report: string | null;
  body: string | null;
  width: number;
};

export const buildSessionDoc = ({
  reviewSections = [],
  setupLog = null,
  verifyReport,
  report,
  body,
  width,
}: BuildSessionDocParams): DocLine[] =>
  sectionsDoc(
    [
      ...(setupLog !== null ? [{ title: "Setup log", markdown: `\`\`\`\n${setupLog}\n\`\`\`` }] : []),
      ...reviewSections,
      { title: "Verifier findings", markdown: verifyReport },
      { title: "Session report", markdown: report, empty: "No report yet — the session writes it when it finishes." },
      { title: "Issue", markdown: body },
    ],
    width,
  );
