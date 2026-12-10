import React from 'react';
import { Box, Text, useInput } from 'ink';
import { theme } from '../theme.js';

interface PermissionPromptProps {
  command: string;
  onAllowOnce: () => void;
  onAllowSession: () => void;
  onDeny: () => void;
}

export const PermissionPrompt: React.FC<PermissionPromptProps> = ({ command, onAllowOnce, onAllowSession, onDeny }) => {
  useInput((input) => {
    if (input.toLowerCase() === 'a') {
      onAllowOnce();
    } else if (input.toLowerCase() === 's') {
      onAllowSession();
    } else if (input.toLowerCase() === 'd') {
      onDeny();
    }
  });

  return (
    <Box borderStyle={theme.border.style} borderColor={theme.colors.warning} flexDirection="column" paddingX={theme.spacing.containerPadX} marginY={theme.spacing.sectionGap}>
      <Box paddingBottom={1} borderBottom borderColor={theme.colors.warning}>
        <Text bold color={theme.colors.warning}>Permission required</Text>
      </Box>
      <Box flexDirection="column" marginTop={1}>
        <Text>Yukt wants to execute:</Text>
        <Box marginY={1} paddingLeft={2}>
          <Text color={theme.colors.primary}>$ {command}</Text>
        </Box>
        <Text><Text bold color={theme.colors.text}>[A]</Text> <Text color={theme.colors.textDim}>Allow once</Text></Text>
        <Text><Text bold color={theme.colors.text}>[S]</Text> <Text color={theme.colors.textDim}>Allow for session</Text></Text>
        <Text><Text bold color={theme.colors.text}>[D]</Text> <Text color={theme.colors.textDim}>Deny</Text></Text>
      </Box>
    </Box>
  );
};
