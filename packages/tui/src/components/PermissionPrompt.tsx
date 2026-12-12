import React from 'react';
import { Box, Text, useInput } from 'ink';
import { theme } from '../theme.js';

interface PermissionPromptProps {
  command: string;
  toolName?: string;
  onAllowOnce: () => void;
  onAllowSession: () => void;
  onDeny: () => void;
}

export const PermissionPrompt: React.FC<PermissionPromptProps> = ({
  command,
  toolName,
  onAllowOnce,
  onAllowSession,
  onDeny,
}) => {
  useInput((input) => {
    if (input.toLowerCase() === 'a' || input.toLowerCase() === 'y') {
      onAllowOnce();
    } else if (input.toLowerCase() === 's') {
      onAllowSession();
    } else if (input.toLowerCase() === 'd' || input.toLowerCase() === 'n') {
      onDeny();
    }
  });

  const lines = command.split(/\r?\n/);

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
          Permission required{toolName ? ` (${toolName})` : ''}
        </Text>
      </Box>
      <Box flexDirection="column" marginTop={1}>
        <Text>Exact operation / preview:</Text>
        <Box flexDirection="column" marginY={1} paddingLeft={2}>
          {lines.map((line, idx) => {
            const color = line.startsWith('+') && !line.startsWith('+++')
              ? theme.colors.success
              : line.startsWith('-') && !line.startsWith('---')
                ? theme.colors.error
                : line.startsWith('@@')
                  ? theme.colors.primaryDim
                  : line.startsWith('[SECURITY WARNING') ||
                      line.toLowerCase().includes('can execute code later')
                    ? theme.colors.warning
                    : theme.colors.primary;
            return (
              <Text key={idx} color={color}>
                {line}
              </Text>
            );
          })}
        </Box>
        <Text>
          <Text bold color={theme.colors.text}>[A]</Text>{' '}
          <Text color={theme.colors.textDim}>Allow once</Text>
        </Text>
        <Text>
          <Text bold color={theme.colors.text}>[S]</Text>{' '}
          <Text color={theme.colors.textDim}>Allow for session</Text>
        </Text>
        <Text>
          <Text bold color={theme.colors.text}>[D]</Text>{' '}
          <Text color={theme.colors.textDim}>Deny</Text>
        </Text>
      </Box>
    </Box>
  );
};
