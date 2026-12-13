import React from 'react';
import { Box, Text } from 'ink';
import { TodoItem } from '@yukt/shared';
import { theme } from '../theme.js';

interface TodoListProps {
  todos: TodoItem[];
}

export const TodoList: React.FC<TodoListProps> = React.memo(({ todos }) => {
  if (todos.length === 0) return null;

  return (
    <Box flexDirection="column" marginY={theme.spacing.sectionGap}>
      <Text bold color={theme.colors.primaryDim}>Tasks</Text>
      {todos.map((item) => {
        const icon =
          item.status === 'completed'
            ? '[✓]'
            : item.status === 'in_progress'
              ? '[~]'
              : item.status === 'cancelled'
                ? '[x]'
                : '[ ]';
        const color =
          item.status === 'completed'
            ? theme.colors.success
            : item.status === 'in_progress'
              ? theme.colors.primary
              : theme.colors.textDim;
        return (
          <Text key={item.id} color={color}>
            {'  '}{icon} {item.content}
          </Text>
        );
      })}
    </Box>
  );
});
