import React from 'react';
import { Box, Text } from 'ink';
import { theme } from '../theme.js';

export interface CommandOption {
  label: string;
  description: string;
  value: string;
}

export const COMMANDS: CommandOption[] = [
  { label: '/agents', description: 'List agents and roles', value: '/agents' },
  { label: '/budget', description: 'Show iteration & budget limits', value: '/budget' },
  { label: '/clear', description: 'Clear context', value: '/clear' },
  { label: '/compact', description: 'Compact session', value: '/compact' },
  { label: '/connect', description: 'Connect provider', value: '/connect' },
  { label: '/diff', description: 'Show session workspace diff', value: '/diff' },
  { label: '/exit', description: 'Exit the app', value: '/exit' },
  { label: '/models', description: 'List available models', value: '/models' },
  { label: '/resume', description: 'Resume a saved session', value: '/resume' },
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
