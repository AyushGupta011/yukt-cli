import React from 'react';
import { Box, Text } from 'ink';
import { theme } from '../theme.js';

export interface AgentStatus {
  name: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
}

interface AgentPipelineProps {
  agents: AgentStatus[];
}

export const AgentPipeline: React.FC<AgentPipelineProps> = ({ agents }) => {
  return (
    <Box flexDirection="column" marginY={theme.spacing.sectionGap}>
      <Text bold color={theme.colors.text}>Agent Pipeline</Text>
      <Box flexDirection="column" paddingLeft={2} marginTop={1}>
        {agents.map((agent, index) => {
          let icon: string = theme.icons.pending;
          let color: string = theme.colors.textDim;
          if (agent.status === 'completed') {
            icon = theme.icons.success;
            color = theme.colors.success;
          } else if (agent.status === 'running') {
            icon = theme.icons.running;
            color = theme.colors.primary;
          } else if (agent.status === 'failed') {
            icon = theme.icons.error;
            color = theme.colors.error;
          }
          
          return (
            <Box key={index}>
              <Text color={color}>{icon} {agent.name.padEnd(15)} </Text>
              <Text color={color}>{agent.status}</Text>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
};
