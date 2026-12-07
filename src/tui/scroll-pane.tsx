import { Box, Text } from "ink";
import type { ReactElement } from "react";
import { theme } from "../theme";
import type { DocLine } from "./markdown-lines";
import { markdownLines, wrap } from "./markdown-lines";

/** Rows a title always takes in a pane header: shorter ones leave blank rows, longer ones end in "…". */
export const TITLE_ROWS = 3;

/** `text` wrapped into exactly `rows` lines: padded with empty ones, the last cut with "…" when it doesn't fit. */
export const fitLines = (text: string, width: number, rows: number): string[] => {
  const lines = wrap(text, width);
  if (lines.length > rows) {
    const last = lines[rows - 1] ?? "";
    lines[rows - 1] = `${last.slice(0, Math.max(0, width - 1)).trimEnd()}…`;
  }
  return [...lines.slice(0, rows), ...Array<string>(Math.max(0, rows - lines.length)).fill("")];
};

/** A pane title in its fixed TITLE_ROWS slot. */
export const titleRows = (title: string, width: number): ReactElement[] =>
  fitLines(title, paneInnerWidth(width), TITLE_ROWS).map((line) => (
    <Text color={theme.text} bold>
      {line || " "}
    </Text>
  ));

/** A slot kept for a row that may be absent, so the rows under it never move. */
export const slot = (row: ReactElement | null | undefined | false | ""): ReactElement => row || <Text> </Text>;

const KIND_COLOR: Record<DocLine["kind"], string> = {
  heading: theme.text,
  text: theme.todo,
  code: theme.secondary,
  quote: theme.tertiary,
  meta: theme.tertiary,
  blank: theme.todo,
};

/** Rows the scrollable doc gets: everything but the header rows, the rule and the footer. */
export const paneDocHeight = (headerRows: number, height: number): number => Math.max(1, height - headerRows - 2);

export const paneInnerWidth = (width: number): number => Math.max(10, width - 3);

export type DocSection = { title: string; markdown: string | null; empty?: string };

/** Titled markdown sections → one scrollable doc. */
export const sectionsDoc = (sections: DocSection[], width: number): DocLine[] => {
  const doc: DocLine[] = [];
  for (const s of sections) {
    if (s.markdown === null && !s.empty) continue;
    if (doc.length > 0) doc.push({ text: "", kind: "blank" });
    doc.push({ text: s.title.toUpperCase(), kind: "meta" });
    const body = s.markdown?.trim()
      ? markdownLines(s.markdown, width)
      : [{ text: s.empty ?? "", kind: "quote" as const }];
    doc.push(...body);
  }
  return doc;
};

type ScrollPaneProps = {
  /** One element per row; fixed above the scrolling doc. */
  header: ReactElement[];
  doc: DocLine[];
  scroll: number;
  width: number;
  height: number;
};

/** The right-hand pane: fixed header rows, a rule, then a doc the wheel scrolls. */
export const ScrollPane = ({ header, doc, scroll, width, height }: ScrollPaneProps): ReactElement => {
  const docHeight = paneDocHeight(header.length, height);
  const maxScroll = Math.max(0, doc.length - docHeight);
  const top = Math.min(scroll, maxScroll);
  return (
    <Box
      flexDirection="column"
      width={width}
      height={height}
      overflow="hidden"
      borderStyle="single"
      borderColor={theme.border}
      borderTop={false}
      borderBottom={false}
      borderRight={false}
      paddingX={1}
    >
      {header.map((row, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: header rows are positional
        <Box key={i} height={1} overflow="hidden">
          {row}
        </Box>
      ))}
      <Text color={theme.border}>{"─".repeat(paneInnerWidth(width))}</Text>
      <Box flexDirection="column" height={docHeight} overflow="hidden">
        {doc.slice(top, top + docHeight).map((line, i) => (
          <Text
            // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional
            key={top + i}
            color={KIND_COLOR[line.kind]}
            bold={line.kind === "heading"}
            wrap="truncate-end"
          >
            {line.text || " "}
          </Text>
        ))}
      </Box>
      <Box justifyContent="flex-end">
        <Text color={theme.quaternary}>
          {maxScroll > 0 ? (top === 0 ? "scroll for more" : `${Math.round((top / maxScroll) * 100)}%`) : " "}
        </Text>
      </Box>
    </Box>
  );
};
