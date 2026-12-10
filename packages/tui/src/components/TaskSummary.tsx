import React from 'react';
import { Box, Text } from 'ink';
import { theme } from '../theme.js';

interface TaskSummaryProps {
  summary: string;
  filesChanged: string[];
  testsPassed: number;
  testsFailed: number;
  model: string;
  toolCalls: number;
  timeStr: string;
}

export const TaskSummary: React.FC<TaskSummaryProps> = ({
  summary,
  filesChanged,
  testsPassed,
  testsFailed,
  model,
  toolCalls,
  timeStr
}) => {
  return (
    <Box flexDirection="column" marginY={theme.spacing.sectionGap}>
      <Text bold color={theme.colors.success}>{theme.icons.success} Task completed</Text>
      
      <Box marginTop={1} flexDirection="column">
        <Text bold color={theme.colors.text}>Summary:</Text>
        <Text color={theme.colors.text}>{summary}</Text>
      </Box>
      
      {filesChanged.length > 0 && (
        <Box marginTop={1} flexDirection="column">
          <Text bold color={theme.colors.text}>Files changed:</Text>
          {filesChanged.map((file, i) => (
            <Text key={i} color={theme.colors.textDim}>- {file}</Text>
          ))}
        </Box>
      )}
      
      <Box marginTop={1} flexDirection="column">
        <Text color={theme.colors.text}>Tests: {testsFailed === 0 ? <Text color={theme.colors.success}>{theme.icons.success} {testsPassed} passed</Text> : <Text color={theme.colors.error}>{theme.icons.error} {testsFailed} failed</Text>}</Text>
        <Text color={theme.colors.text}>Model: <Text color={theme.colors.textDim}>{model}</Text></Text>
        <Text color={theme.colors.text}>Tool calls: <Text color={theme.colors.textDim}>{toolCalls}</Text></Text>
        <Text color={theme.colors.text}>Time: <Text color={theme.colors.textDim}>{timeStr}</Text></Text>
      </Box>
    </Box>
  );
};
