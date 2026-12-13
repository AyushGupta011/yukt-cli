import React from 'react';
import { Box, Text } from 'ink';
import { PulseSpinner } from './PulseSpinner.js';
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

const MAX_VISIBLE_TOOLS = 6;

export const ToolStatus: React.FC<ToolStatusProps> = React.memo(({ tools }) => {
  if (tools.length === 0) return null;

  const hiddenCount = Math.max(0, tools.length - MAX_VISIBLE_TOOLS);
  const visibleTools = hiddenCount > 0 ? tools.slice(-MAX_VISIBLE_TOOLS) : tools;

  return (
    <Box flexDirection="column" marginY={theme.spacing.sectionGap}>
      {hiddenCount > 0 && (
        <Text color={theme.colors.textDim}>… {hiddenCount} earlier tool step{hiddenCount === 1 ? '' : 's'}</Text>
      )}
      {visibleTools.map((tool) => (
        <Box key={tool.id}>
          {tool.status === 'running' && (
            <Text color={theme.colors.primary} wrap="truncate-end"><PulseSpinner /> {tool.message}</Text>
          )}
          {tool.status === 'success' && (
            <Text color={theme.colors.success} wrap="truncate-end">{theme.icons.success} {tool.message}</Text>
          )}
          {tool.status === 'error' && (
            <Text color={theme.colors.error} wrap="truncate-end">{theme.icons.error} {tool.message}</Text>
          )}
        </Box>
      ))}
    </Box>
  );
});
