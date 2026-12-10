import React from 'react';
import { Box, Text } from 'ink';
import { theme } from '../theme.js';

interface ErrorDisplayProps {
  error: Error | string;
  onDismiss?: () => void;
}

export const ErrorDisplay: React.FC<ErrorDisplayProps> = ({ error, onDismiss }) => {
  const message = typeof error === 'string' ? error : error.message;
  return (
    <Box marginY={theme.spacing.sectionGap} padding={theme.spacing.containerPadX} borderStyle={theme.border.style} borderColor={theme.colors.error} flexDirection="column">
      <Text bold color={theme.colors.error}>⚠ Error:</Text>
      <Text color={theme.colors.text}>{message}</Text>
      {onDismiss && <Text color={theme.colors.textDim}>Press any key to dismiss</Text>}
    </Box>
  );
};
