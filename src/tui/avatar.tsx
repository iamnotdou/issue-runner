import { Text } from "ink";
import type { ReactElement } from "react";
import type { AvatarSize } from "./avatars";
import { AVATAR_CELLS, initialsOf, placeholderRow, useAvatar } from "./avatars";

/**
 * A GitHub profile photo (src/tui/avatars.ts), or coloured initials until it
 * arrives or where the terminal can't draw images. `row` picks which line of a
 * two-line (pane) avatar this element draws.
 */
export const Avatar = ({ login, size, row = 0 }: { login: string; size: AvatarSize; row?: number }): ReactElement => {
  const id = useAvatar(login, size);
  const { cols } = AVATAR_CELLS[size];
  if (id !== null) return <Text color={`ansi256(${id})`}>{placeholderRow(row, cols)}</Text>;
  const { text, color } = initialsOf(login);
  const content = size === "row" ? text : row === 0 ? ` ${text} ` : " ".repeat(cols);
  return (
    <Text backgroundColor={color} color="#0F0F11" bold>
      {content}
    </Text>
  );
};
