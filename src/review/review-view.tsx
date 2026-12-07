import { Box, Text } from "ink";
import type { ReactElement } from "react";
import { theme } from "../theme";
import type { DocSection } from "../tui/scroll-pane";
import type { ReviewView } from "./review";

const verdictColor = (verdict: string): string =>
  /^READY/i.test(verdict) ? theme.inReview : /^WRONG/i.test(verdict) ? theme.urgent : theme.high;

/** The pane header's review row: phase while it runs, the verdict once done. */
export const ReviewLine = ({ view }: { view: ReviewView }): ReactElement => {
  const { record, live } = view;
  const state =
    record.phase === "done" ? (
      <Text color={verdictColor(record.verdict ?? "")} wrap="truncate-end">
        {record.verdict}
      </Text>
    ) : !live ? (
      <Text color={theme.tertiary}>ended before finishing — b starts it again</Text>
    ) : (
      <Text color={theme.inProgress}>
        ● {record.phase === "blind" ? "reading the PR blind" : "comparing with the issue"}
      </Text>
    );
  return (
    <Box gap={1}>
      <Text color={theme.tertiary}>review PR #{record.pr}</Text>
      {!record.appliesCleanly && <Text color={theme.urgent}>conflicts</Text>}
      {state}
    </Box>
  );
};

export const reviewSections = (view: ReviewView | null): DocSection[] =>
  view
    ? [
        { title: "PR review: compared with the issue", markdown: view.review },
        { title: "PR review: blind", markdown: view.blind, empty: "Reading the PR without the issue…" },
      ]
    : [];
