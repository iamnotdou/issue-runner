import { Text } from "ink";
import type { ReactElement } from "react";
import type { DiffStat } from "../git";
import type { SessionLiveness } from "../launch";
import type { PrInfo, TrackedIssue } from "../state";
import { theme } from "../theme";
import { PR_STATE_COLOR, PrIcon, prIconState } from "./github-icons";

export const LiveBadge = ({
  liveness,
  label,
}: {
  liveness: SessionLiveness | undefined;
  label?: string;
}): ReactElement => {
  const prefix = label ? `${label} ` : "";
  if (liveness === "running") return <Text color={theme.inProgress}>{prefix}● live</Text>;
  if (liveness === "ended") return <Text color={theme.tertiary}>{prefix}○ ended</Text>;
  return <Text color={theme.quaternary}>{label ? `${prefix}-` : "-"}</Text>;
};

const CHECK_GLYPH: Record<PrInfo["checks"], { glyph: string; color: string }> = {
  pass: { glyph: "✓", color: theme.inReview },
  fail: { glyph: "✗", color: theme.urgent },
  pending: { glyph: "◌", color: theme.inProgress },
  none: { glyph: "", color: theme.tertiary },
};

export const PrBadge = ({ pr }: { pr: PrInfo | null }): ReactElement => {
  if (!pr) return <Text color={theme.quaternary}>-</Text>;
  const check = CHECK_GLYPH[pr.checks];
  const state = prIconState(pr);
  return (
    <Text>
      <PrIcon state={state} />
      <Text color={theme.tertiary}> #{pr.number} </Text>
      <Text color={PR_STATE_COLOR[state]}>{state}</Text>
      {pr.state === "OPEN" && check.glyph ? <Text color={check.color}> {check.glyph}</Text> : null}
    </Text>
  );
};

export const VerifyBadge = ({
  issue,
  verifier,
}: {
  issue: TrackedIssue;
  verifier: SessionLiveness | undefined;
}): ReactElement => {
  if (issue.status === "verifying") return <Text color={theme.inProgress}>◌ checking</Text>;
  if (issue.verdict === "pass") return <Text color={theme.inReview}>✓ pass</Text>;
  if (issue.verdict === "fail") return <Text color={theme.urgent}>✗ fail</Text>;
  if (verifier === "running") return <Text color={theme.inProgress}>◌ checking</Text>;
  return <Text color={theme.quaternary}>-</Text>;
};

export const ChangesText = ({ stat }: { stat: DiffStat | null | undefined }): ReactElement => {
  if (!stat || stat.commits === 0) return <Text color={theme.quaternary}>-</Text>;
  return (
    <Text>
      <Text color={theme.inReview}>+{stat.added}</Text>
      <Text color={theme.urgent}> −{stat.removed}</Text>
      <Text color={theme.tertiary}> {stat.commits}c</Text>
    </Text>
  );
};
