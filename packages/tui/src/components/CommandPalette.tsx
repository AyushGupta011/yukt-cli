import React from 'react';
import { Box, Text } from 'ink';
import { theme } from '../theme.js';

export interface CommandOption {
  label: string;
  description: string;
  value: string;
}

export const COMMANDS: CommandOption[] = [
  { label: '/agents', description: 'Switch agent', value: '/agents' },
  { label: '/compact', description: 'Compact session', value: '/compact' },
  { label: '/connect', description: 'Connect provider', value: '/connect' },
  { label: '/copy', description: 'Copy session transcript', value: '/copy' },
  { label: '/debug', description: 'View debug info', value: '/debug' },
  { label: '/diff', description: 'Open diff viewer', value: '/diff' },
  { label: '/editor', description: 'Open editor', value: '/editor' },
  { label: '/exit', description: 'Exit the app', value: '/exit' },
  { label: '/export', description: 'Export session transcript', value: '/export' },
  { label: '/fork', description: 'Fork session', value: '/fork' },
  { label: '/models', description: 'Switch model', value: '/models' },
  { label: '/clear', description: 'Clear context', value: '/clear' },
];

interface CommandPaletteProps {
  options: CommandOption[];
  selectedIndex: number;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ options, selectedIndex }) => {
  if (options.length === 0) return null;

  return (
    <Box flexDirection="column" borderStyle={theme.border.style} padding={0} width={50} borderColor={theme.colors.border}>
      {options.map((opt, idx) => {
        const isSelected = idx === selectedIndex;
        // Replicate the orange/yellow selection style from opencode
        return (
          <Box key={opt.value} paddingX={1}>
            <Text backgroundColor={isSelected ? theme.colors.warning : undefined}>
              <Text color={isSelected ? 'black' : theme.colors.text} bold={isSelected}>{opt.label.padEnd(12)}</Text>
              <Text color={isSelected ? 'black' : theme.colors.textDim}>{opt.description.padEnd(36)}</Text>
            </Text>
          </Box>
        );
      })}
    </Box>
  );
};
