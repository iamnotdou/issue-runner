import { Box, Text } from "ink";
import type { ReactElement } from "react";
import type { Skill } from "../skills";
import { theme } from "../theme";

type SkillPickerProps = {
  skills: Skill[];
  cursor: number;
  issues: number[];
  height: number;
};

export const SkillPicker = ({ skills, cursor, issues, height }: SkillPickerProps): ReactElement => {
  const rows = Math.max(1, height - 2);
  const offset = Math.max(0, Math.min(cursor - Math.floor(rows / 2), skills.length - rows));
  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      <Box paddingX={1}>
        <Text>
          <Text color={theme.secondary}>Start </Text>
          <Text color={theme.text} bold>
            {issues.map((n) => `#${n}`).join(" ")}
          </Text>
          <Text color={theme.secondary}> with</Text>
        </Text>
      </Box>
      <Text> </Text>
      {skills.slice(offset, offset + rows).map((skill, i) => {
        const active = offset + i === cursor;
        return (
          <Box
            key={`${skill.source}:${skill.name}`}
            paddingX={1}
            gap={1}
            backgroundColor={active ? theme.rowSelected : undefined}
          >
            <Box width={1} flexShrink={0}>
              <Text color={theme.accentBright}>{active ? "▍" : " "}</Text>
            </Box>
            <Box width={30} flexShrink={0}>
              <Text color={active ? theme.text : theme.todo} bold={active} wrap="truncate-end">
                {skill.name}
              </Text>
            </Box>
            <Box width={9} flexShrink={0}>
              <Text color={skill.source === "built-in" ? theme.accentBright : theme.tertiary}>{skill.source}</Text>
            </Box>
            <Box flexGrow={1} flexShrink={1} minWidth={10}>
              <Text color={theme.secondary} wrap="truncate-end">
                {skill.description}
              </Text>
            </Box>
          </Box>
        );
      })}
    </Box>
  );
};
