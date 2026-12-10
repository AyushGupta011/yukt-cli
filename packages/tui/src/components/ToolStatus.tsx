import React from 'react';
import { Box, Text } from 'ink';
import Spinner from 'ink-spinner';
import { theme } from '../theme.js';

export interface ToolExecution {
  id: string;
  name: string;
  status: 'running' | 'success' | 'error';
  message: string;
}

interface ToolStatusProps {
  tools: ToolExecution[];
}

export const ToolStatus: React.FC<ToolStatusProps> = ({ tools }) => {
  if (tools.length === 0) return null;

  return (
    <Box flexDirection="column" marginY={theme.spacing.sectionGap}>
      {tools.map((tool) => (
        <Box key={tool.id}>
          {tool.status === 'running' && (
            <Text color={theme.colors.primary}><Spinner type="dots" /> {tool.message}</Text>
          )}
          {tool.status === 'success' && (
            <Text color={theme.colors.success}>{theme.icons.success} {tool.message}</Text>
          )}
          {tool.status === 'error' && (
            <Text color={theme.colors.error}>{theme.icons.error} {tool.message}</Text>
          )}
        </Box>
      ))}
    </Box>
  );
};
