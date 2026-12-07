import { Box, Text } from "ink";
import type { ReactElement } from "react";
import type { SessionLiveness } from "../launch";
import { theme } from "../theme";

export type PreviewRole = "fixer" | "verifier";

type TerminalPreviewProps = {
  issue: number | null;
  /** What the window is (fixer, verifier, AI review…); null when there is none. */
  role: string | null;
  /** The right-hand hint; defaults to how to type into a fixer / verifier. */
  hint?: string;
  /** Shown instead of the screen when there is no window. */
  empty?: string;
  /** The window was looked for and is gone. */
  missing?: boolean;
  liveness: SessionLiveness;
  lines: string[];
  ready: boolean;
  scrollBack: number;
  width: number;
  /** Screen rows, not counting the title row. */
  height: number;
};

const RESET = "\x1b[0m";

/** The hovered session's tmux screen, read-only, under the sessions list. */
export const TerminalPreview = ({
  issue,
  role,
  hint,
  empty,
  missing,
  liveness,
  lines,
  ready,
  scrollBack,
  width,
  height,
}: TerminalPreviewProps): ReactElement => {
  const placeholder =
    issue === null
      ? "No session selected"
      : role === null
        ? (empty ?? `#${issue} has no session yet`)
        : ready
          ? null
          : missing
            ? "Its session is closed"
            : "Connecting…";
  return (
    <Box flexDirection="column" width={width} height={height + 1} overflow="hidden">
      <Box paddingX={1} height={1}>
        <Text wrap="truncate-end">
          <Text color={theme.tertiary}>TERMINAL</Text>
          {issue !== null && role !== null && (
            <>
              <Text color={theme.secondary}>
                {"  "}#{issue} {role}
              </Text>
              <Text color={liveness === "running" ? theme.inReview : theme.tertiary}>
                {"  "}
                {liveness === "running" ? "● live" : "○ ended"}
              </Text>
              {scrollBack > 0 && <Text color={theme.inProgress}>{`  ↑ ${scrollBack} lines back`}</Text>}
            </>
          )}
        </Text>
        <Box flexGrow={1} />
        <Text color={theme.quaternary}>
          {hint ?? (role ? `${role === "fixer" ? "enter" : "w"} to type · t hides` : "t hides")}
        </Text>
      </Box>
      <Box flexDirection="column" paddingX={1} height={height} overflow="hidden">
        {placeholder ? (
          <Text color={theme.tertiary}>{placeholder}</Text>
        ) : (
          lines.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: screen rows are positional
            <Text key={i} wrap="truncate-end">
              {line ? `${line}${RESET}` : " "}
            </Text>
          ))
        )}
      </Box>
    </Box>
  );
};
