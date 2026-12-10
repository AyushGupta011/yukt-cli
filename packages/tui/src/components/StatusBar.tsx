import React from 'react';
import { Box, Text, useStdout } from 'ink';
import Spinner from 'ink-spinner';
import { theme } from '../theme.js';

interface StatusBarProps {
  model: string;
  workspaceName: string;
  tokenUsage: number;
  elapsedTime: string;
  toolCalls: number;
  isProcessing?: boolean;
}

export const StatusBar: React.FC<StatusBarProps> = ({ workspaceName, tokenUsage, elapsedTime, toolCalls, model, isProcessing }) => {
  const { stdout } = useStdout();
  const termWidth = stdout?.columns || 80;
  const formattedTokens = tokenUsage > 1000 ? (tokenUsage / 1000).toFixed(1) + 'K' : tokenUsage.toString();

  return (
    <Box 
      justifyContent="space-between" 
      width={termWidth}
      borderStyle={theme.border.style}
      borderTop={true} 
      borderBottom={false} 
      borderLeft={false} 
      borderRight={false} 
      borderColor={theme.colors.border}
    >
      <Box>
        {isProcessing && <Text color={theme.colors.warning}><Spinner type="dots" /> </Text>}
        <Text color={theme.colors.textDim}>{workspaceName || process.cwd()}</Text>
        <Text color={theme.colors.textDim}> {theme.icons.dot} </Text>
        <Text color={theme.colors.textDim}>{model}</Text>
      </Box>
      <Box gap={1}>
        <Text color={theme.colors.textDim}>{formattedTokens} tokens</Text>
        <Text color={theme.colors.textDim}>{theme.icons.dot}</Text>
        <Text color={theme.colors.textDim}>{elapsedTime}</Text>
        <Text color={theme.colors.textDim}>{theme.icons.dot}</Text>
        <Text color={theme.colors.textDim}>{toolCalls} calls</Text>
        <Text bold color={theme.colors.text}>ctrl+p</Text>
        <Text color={theme.colors.textDim}>commands</Text>
      </Box>
    </Box>
  );
};
