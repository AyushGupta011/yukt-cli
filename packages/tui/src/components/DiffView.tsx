import React from 'react';
import { Box, Text } from 'ink';
import { renderDiff } from '../renderer.js';
import { theme } from '../theme.js';

interface DiffViewProps {
  diff: string;
}

export const DiffView: React.FC<DiffViewProps> = ({ diff }) => {
  return (
    <Box flexDirection="column" marginY={theme.spacing.sectionGap} borderStyle={theme.border.style} borderColor={theme.colors.border}>
      <Text>{renderDiff(diff)}</Text>
    </Box>
  );
};
