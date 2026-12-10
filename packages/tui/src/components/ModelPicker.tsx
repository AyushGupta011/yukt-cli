import React from 'react';
import { Box, Text } from 'ink';
import SelectInput from 'ink-select-input';

interface ModelPickerProps {
  models: { label: string; value: string }[];
  onSelect: (model: string) => void;
}

export const ModelPicker: React.FC<ModelPickerProps> = ({ models, onSelect }) => {
  return (
    <Box flexDirection="column" marginY={1}>
      <Text bold>Select Model:</Text>
      <SelectInput items={models} onSelect={(item) => onSelect(item.value)} />
    </Box>
  );
};
