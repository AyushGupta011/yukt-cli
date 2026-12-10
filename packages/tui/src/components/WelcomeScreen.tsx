import React from 'react';
import { Box, Text } from 'ink';
import SelectInput from 'ink-select-input';

interface WelcomeScreenProps {
  onSelectProvider: (provider: string) => void;
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({ onSelectProvider }) => {
  const items = [
    { label: 'Anthropic', value: 'anthropic' },
    { label: 'OpenAI', value: 'openai' },
    { label: 'Ollama (Local)', value: 'ollama' }
  ];

  return (
    <Box flexDirection="column" marginY={1}>
      <Text bold color="cyan">Welcome to Yukt! ⚡</Text>
      <Text>Please select your preferred AI provider to get started:</Text>
      <Box marginTop={1}>
        <SelectInput items={items} onSelect={(item) => onSelectProvider(item.value)} />
      </Box>
    </Box>
  );
};
