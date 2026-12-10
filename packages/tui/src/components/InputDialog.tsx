import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import TextInput from 'ink-text-input';
import { theme } from '../theme.js';

interface InputDialogProps {
  title: string;
  placeholder?: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

export const InputDialog: React.FC<InputDialogProps> = ({ title, placeholder, onSubmit, onCancel }) => {
  const [value, setValue] = useState('');

  useInput((_, key) => {
    if (key.escape) {
      onCancel();
    }
  });

  return (
    <Box flexDirection="column" borderStyle={theme.border.style} borderColor={theme.colors.borderAccent} padding={theme.spacing.containerPadX} width={60}>
      <Box marginBottom={1}>
        <Text bold color={theme.colors.primary}>{title}</Text>
      </Box>
      <Box marginBottom={1} flexDirection="row">
        <Box marginRight={1}>
          <Text color={theme.colors.textDim}>&gt;</Text>
        </Box>
        <Box flexGrow={1}>
          {/* @ts-ignore */}
          <TextInput 
            value={value} 
            onChange={setValue} 
            onSubmit={() => onSubmit(value)} 
            placeholder={placeholder} 
          />
        </Box>
      </Box>
      <Box marginTop={1}>
        <Text color={theme.colors.textDim} dimColor>Press Enter to submit, Esc to cancel</Text>
      </Box>
    </Box>
  );
};
