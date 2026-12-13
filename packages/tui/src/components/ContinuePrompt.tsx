import React from 'react';
import { Box, Text, useInput } from 'ink';
import { TodoItem } from '@yukt/shared';
import { theme } from '../theme.js';

export interface ContinuePromptProps {
  used: number;
  limit: number;
  defaultExtension: number;
  filesChanged: string[];
  todos: TodoItem[];
  lastAction: string;
  onRespond: (shouldContinue: boolean) => void;
}

export const ContinuePrompt: React.FC<ContinuePromptProps> = ({
  used,
  limit,
  defaultExtension,
  filesChanged,
  todos,
  lastAction,
  onRespond,
}) => {
  useInput((input, key) => {
    const lower = input.toLowerCase();
    if (lower === 'y') {
      onRespond(true);
    } else if (lower === 'n' || key.return || key.escape) {
      onRespond(false);
    }
  });

  const doneTodos = todos.filter((t) => t.status === 'completed').length;

  return (
    <Box
      borderStyle={theme.border.style}
      borderColor={theme.colors.warning}
      flexDirection="column"
      paddingX={theme.spacing.containerPadX}
      marginY={theme.spacing.sectionGap}
    >
      <Box paddingBottom={1} borderBottom borderColor={theme.colors.warning}>
        <Text bold color={theme.colors.warning}>
          Iteration limit reached ({used}/{limit} iterations)
        </Text>
      </Box>

      <Box flexDirection="column" marginTop={1}>
        <Text bold color={theme.colors.text}>
          Progress so far:
        </Text>
        <Text color={theme.colors.textDim}>
          Files changed:{' '}
          <Text color={theme.colors.text}>
            {filesChanged.length > 0 ? filesChanged.join(', ') : 'none'}
          </Text>
        </Text>
        <Text color={theme.colors.textDim}>
          Todos:{' '}
          <Text color={theme.colors.text}>
            {todos.length > 0
              ? `${doneTodos}/${todos.length} completed (${todos
                  .map((t) => `[${t.status}] ${t.content}`)
                  .join('; ')})`
              : 'none'}
          </Text>
        </Text>
        <Text color={theme.colors.textDim}>
          Last action: <Text color={theme.colors.text}>{lastAction || 'none'}</Text>
        </Text>
      </Box>

      <Box marginTop={1}>
        <Text bold color={theme.colors.primary}>
          Continue with +{defaultExtension} iterations? (y/N)
        </Text>
      </Box>
    </Box>
  );
};
