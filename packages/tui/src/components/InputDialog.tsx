import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import TextInput from 'ink-text-input';
import { theme } from '../theme.js';

interface InputDialogProps {
  title: string;
  placeholder?: string;
  mask?: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

export const InputDialog: React.FC<InputDialogProps> = ({ title, placeholder, mask, onSubmit, onCancel }) => {
  const [value, setValue] = useState('');
  const effectiveMask = mask && !value.startsWith('$') ? mask : undefined;

  useInput((_, key) => {
    if (key.escape) {
      onCancel();
    }
  });

  return (
    <Box flexDirection="column" flexShrink={0} borderStyle={theme.border.style} borderColor={theme.colors.borderAccent} padding={theme.spacing.containerPadX} width={60}>
      <Box marginBottom={1}>
        <Text bold color={theme.colors.primary}>{title}</Text>
      </Box>
      <Box marginBottom={1} flexDirection="row">
        <Box marginRight={1}>
          <Text color={theme.colors.textDim}>&gt;</Text>
        </Box>
        <Box flexGrow={1}>
          <TextInput
            value={value}
            onChange={setValue}
            onSubmit={() => onSubmit(value)}
            placeholder={placeholder}
            mask={effectiveMask}
          />
        </Box>
      </Box>
      <Box marginTop={1}>
        <Text color={theme.colors.textDim} dimColor>Press Enter to submit, Esc to cancel</Text>
      </Box>
    </Box>
  );
};
