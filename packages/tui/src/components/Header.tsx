import React from 'react';
import { Box, Text } from 'ink';
import { theme } from '../theme.js';

interface HeaderProps {
  version: string;
  model: string;
  workspaceName: string;
}

export const Header: React.FC<HeaderProps> = ({ version, model, workspaceName }) => {
  return (
    <Box borderStyle={theme.border.style} borderColor={theme.colors.borderAccent} flexDirection="column" paddingX={theme.spacing.containerPadX}>
      <Box justifyContent="space-between">
        <Text bold color={theme.colors.primary}>YUKT ⚡</Text>
        <Text color={theme.colors.textDim}>v{version}</Text>
      </Box>
      <Box justifyContent="space-between" marginTop={1}>
        <Text color={theme.colors.text}>Autonomous Coding Intelligence</Text>
        <Text color={theme.colors.textDim}>Model: <Text color={theme.colors.primary}>{model}</Text> | WS: <Text color={theme.colors.primary}>{workspaceName}</Text></Text>
      </Box>
    </Box>
  );
};
