import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import SelectInput from 'ink-select-input';
import TextInput from 'ink-text-input';
import { theme } from '../theme.js';

interface Option {
  label: string;
  value: string;
}

interface SelectDialogProps {
  title: string;
  options: Option[];
  onSelect: (value: string) => void;
  onCancel: () => void;
  onConnectProvider?: () => void;
}

export const SelectDialog: React.FC<SelectDialogProps> = ({ title, options, onSelect, onCancel, onConnectProvider }) => {
  const [query, setQuery] = useState('');

  const filteredOptions = options.filter(opt =>
    opt.label.toLowerCase().includes(query.toLowerCase()) || 
    opt.value.toLowerCase().includes(query.toLowerCase())
  );

  useInput((input, key) => {
    if (key.escape) {
      onCancel();
    }
    const isCtrlA = key.ctrl && input && (input.toLowerCase() === 'a' || input === '\x01');
    if (isCtrlA && onConnectProvider) {
      onConnectProvider();
    }
  });

  return (
    <Box flexDirection="column" borderStyle={theme.border.style} borderColor={theme.colors.borderAccent} padding={theme.spacing.containerPadX} width={60}>
      <Box marginBottom={1}>
        <Text bold color={theme.colors.primary}>{title}</Text>
      </Box>
      <Box marginBottom={1} flexDirection="row">
        <Box marginRight={1}>
          <Text color={theme.colors.textDim}>Search:</Text>
        </Box>
        <Box flexGrow={1}>
          {/* @ts-ignore ink-text-input doesn't strictly need onSubmit but we will safely omit it */}
          <TextInput value={query} onChange={setQuery} placeholder="Type to filter..." />
        </Box>
      </Box>
      <Box flexDirection="column" height={8}>
        {filteredOptions.length > 0 ? (
          <SelectInput
            items={filteredOptions}
            onSelect={(item) => onSelect(item.value)}
          />
        ) : (
          <Text color={theme.colors.textDim}>No matches found.</Text>
        )}
      </Box>
      <Box marginTop={1} flexDirection="row" justifyContent="space-between">
        <Text color={theme.colors.textDim} dimColor>Press Esc to cancel</Text>
        {onConnectProvider && (
          <Text color={theme.colors.textDim}>Connect provider <Text color={theme.colors.primary}>ctrl+a</Text></Text>
        )}
      </Box>
    </Box>
  );
};
