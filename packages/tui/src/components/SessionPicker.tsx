import React from 'react';
import { Box, Text } from 'ink';
import SelectInput from 'ink-select-input';

interface Session {
  id: string;
  name: string;
  updatedAt: Date;
}

interface SessionPickerProps {
  sessions: Session[];
  onSelect: (sessionId: string) => void;
}

export const SessionPicker: React.FC<SessionPickerProps> = ({ sessions, onSelect }) => {
  const items = sessions.map(s => ({
    label: `${s.name} (${s.updatedAt.toLocaleString()})`,
    value: s.id
  }));

  return (
    <Box flexDirection="column" marginY={1}>
      <Text bold>Resume Session:</Text>
      <SelectInput items={items} onSelect={(item) => onSelect(item.value)} />
    </Box>
  );
};
