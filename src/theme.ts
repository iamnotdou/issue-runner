// Linear's dark palette. The terminal's own background stands in for
// Linear's #08090A, so set your terminal close to it for the full look.
export const theme = {
  text: "#F7F8F8",
  secondary: "#8A8F98",
  tertiary: "#62666D",
  quaternary: "#3E4046",
  border: "#23252A",
  rowSelected: "#1C1D21",
  accent: "#5E6AD2",
  accentBright: "#7170FF",
  // Linear workflow-state colours.
  backlog: "#95A2B3",
  todo: "#E2E2E2",
  inProgress: "#F2C94C",
  inReview: "#4CB782",
  done: "#5E6AD2",
  canceled: "#95A2B3",
  urgent: "#EB5757",
  high: "#FC7840",
} as const;

export type ThemeColor = (typeof theme)[keyof typeof theme];
