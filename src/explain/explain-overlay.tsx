import { Box, Text } from "ink";
import type { ReactElement } from "react";
import { theme } from "../theme";
import type { DocLine } from "../tui/markdown-lines";
import { markdownLines } from "../tui/markdown-lines";
import type { UseExplanationReturnType } from "./use-explanation";

const KIND_COLOR: Record<DocLine["kind"], string> = {
  heading: theme.accentBright,
  text: theme.todo,
  code: theme.secondary,
  quote: theme.tertiary,
  meta: theme.tertiary,
  blank: theme.todo,
};

/** Text width inside the overlay (two columns of padding each side). */
export const explainTextWidth = (width: number): number => Math.max(20, Math.min(100, width - 4));

export const explainLines = (state: UseExplanationReturnType, width: number): DocLine[] =>
  state.explanation ? markdownLines(state.explanation.text, explainTextWidth(width)) : [];

/** Rows the text gets: the overlay minus its title, rule and status rows. */
export const explainBodyHeight = (height: number): number => Math.max(1, height - 3);

type ExplainOverlayProps = {
  number: number;
  title: string;
  state: UseExplanationReturnType;
  scroll: number;
  width: number;
  height: number;
};

/** Full-body overlay with the Turkish explanation of one issue. */
export const ExplainOverlay = ({ number, title, state, scroll, width, height }: ExplainOverlayProps): ReactElement => {
  const lines = explainLines(state, width);
  const bodyHeight = explainBodyHeight(height);
  const maxScroll = Math.max(0, lines.length - bodyHeight);
  const top = Math.min(scroll, maxScroll);
  const status = state.generating
    ? state.explanation
      ? "◌ yeniden yazılıyor…"
      : "◌ açıklama yazılıyor — kapatabilirsin, bitince burada olur"
    : state.error
      ? `yazılamadı: ${state.error} — r tekrar dener`
      : state.stale
        ? "bu açıklamadan sonra yeni gelişme oldu — r yeniden yazar"
        : state.explanation
          ? `${new Date(state.explanation.createdAt).toLocaleString("tr-TR")} tarihinde yazıldı`
          : "";
  return (
    <Box flexDirection="column" width={width} height={height} paddingX={2}>
      <Text wrap="truncate-end">
        <Text color={theme.accent}>◆ </Text>
        <Text color={theme.text} bold>
          Açıklama
        </Text>
        <Text color={theme.tertiary}>
          {"  "}#{number} {title}
        </Text>
      </Text>
      <Text color={theme.border}>{"─".repeat(Math.max(0, width - 4))}</Text>
      <Box flexDirection="column" height={bodyHeight} overflow="hidden">
        {lines.length === 0 ? (
          <Text color={theme.tertiary}>
            {state.generating ? "Claude bu issue'yu okuyor ve sade Türkçe ile anlatıyor…" : " "}
          </Text>
        ) : (
          lines.slice(top, top + bodyHeight).map((line, i) => (
            <Text
              // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional
              key={top + i}
              color={KIND_COLOR[line.kind]}
              bold={line.kind === "heading"}
              wrap="truncate-end"
            >
              {line.text || " "}
            </Text>
          ))
        )}
      </Box>
      <Box>
        <Text color={state.error || state.stale ? theme.high : theme.tertiary} wrap="truncate-end">
          {status}
        </Text>
        <Box flexGrow={1} />
        <Text color={theme.quaternary}>
          {maxScroll > 0 ? (top === 0 ? "kaydır" : `${Math.round((top / maxScroll) * 100)}%`) : ""}
        </Text>
      </Box>
    </Box>
  );
};
