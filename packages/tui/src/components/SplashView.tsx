import React from 'react';
import { Box, Text, useStdout } from 'ink';
import { InputPrompt } from './InputPrompt.js';
import { theme } from '../theme.js';

export interface SplashViewProps {
  onSubmit: (prompt: string) => void;
  model: string;
  workspaceName: string;
}

export const SplashView: React.FC<SplashViewProps> = ({ onSubmit, model }) => {
  const { stdout } = useStdout();
  const termWidth = stdout?.columns || 80;
  const termHeight = stdout?.rows || 24;

  const handleSubmit = (text: string) => {
    onSubmit(text);
  };

  return (
    <Box 
      flexDirection="column" 
      width={termWidth} 
      height={termHeight - 1}
      paddingBottom={1}
    >
      <Box flexGrow={1} justifyContent="center" alignItems="center" flexDirection="column">
        {/* Block Logo */}
        <Box flexDirection="column" alignItems="center" marginBottom={3}>
          <Text bold color={theme.colors.text}>
{`██    ██ ██    ██ ██   ██ ████████
 ██  ██  ██    ██ ██  ██     ██   
  ████   ██    ██ █████      ██   
   ██    ██    ██ ██  ██     ██   
   ██     ██████  ██   ██    ██   `}
          </Text>
        </Box>
        
        <Box width={termWidth - 8}>
          <InputPrompt 
            onSubmit={handleSubmit} 
            activeModel={model} 
            activeAgent="yukt-cli" 
          />
        </Box>
        
        <Box marginTop={3}>
          <Text color={theme.colors.textDim}>
            <Text color={theme.colors.warning}>● Tip</Text> Use <Text bold color={theme.colors.textDim}>ctrl+x 1</Text> through <Text bold color={theme.colors.textDim}>ctrl+x 9</Text> to switch pinned sessions
          </Text>
        </Box>
      </Box>

      {/* Footer */}
      <Box width="100%" justifyContent="space-between" paddingX={1}>
        <Text color={theme.colors.textDim}>{process.cwd().split('\\').slice(-2).join('\\')}</Text>
        <Text color={theme.colors.textDim}>v0.1.0</Text>
      </Box>
    </Box>
  );
};
