import React from 'react';
import { Box, Text, useStdout } from 'ink';
import { InputPrompt } from './InputPrompt.js';
import { theme } from '../theme.js';

export interface SplashViewProps {
  onSubmit: (prompt: string) => void;
  model: string;
  workspaceName: string;
  activeAgent?: string;
  onSwitchAgent?: () => void;
}

export const SplashView: React.FC<SplashViewProps> = ({
  onSubmit,
  model,
  activeAgent = 'code native',
  onSwitchAgent,
}) => {
  const { stdout } = useStdout();
  const termWidth = stdout?.columns || 80;
  const termHeight = stdout?.rows || 24;
  const compact = termHeight < 22;

  const handleSubmit = (text: string) => {
    onSubmit(text);
  };

  return (
    <Box
      flexDirection="column"
      width={termWidth}
      minHeight={Math.max(12, termHeight - 1)}
      paddingBottom={compact ? 0 : 1}
    >
      <Box flexGrow={1} justifyContent="center" alignItems="center" flexDirection="column">
        {/* Block Logo */}
        <Box flexDirection="column" alignItems="center" marginBottom={compact ? 1 : 3} flexShrink={0}>
          <Text bold color={theme.colors.text}>
{`██    ██ ██    ██ ██   ██ ████████
 ██  ██  ██    ██ ██  ██     ██   
  ████   ██    ██ █████      ██   
   ██    ██    ██ ██  ██     ██   
   ██     ██████  ██   ██    ██   `}
          </Text>
        </Box>

        <Box width={Math.max(28, termWidth - 8)} flexShrink={0}>
          <InputPrompt
            onSubmit={handleSubmit}
            activeModel={model}
            activeAgent={activeAgent}
            onSwitchAgent={onSwitchAgent}
          />
        </Box>

        {!compact && (
          <Box marginTop={3} flexShrink={0}>
            <Text color={theme.colors.textDim}>
              <Text color={theme.colors.warning}>● Tip</Text> Use <Text bold color={theme.colors.textDim}>ctrl+x 1</Text> through <Text bold color={theme.colors.textDim}>ctrl+x 9</Text> to switch pinned sessions
            </Text>
          </Box>
        )}
      </Box>

      {/* Footer */}
      <Box width="100%" justifyContent="space-between" paddingX={1} flexShrink={0}>
        <Text color={theme.colors.textDim}>{process.cwd().split('\\').slice(-2).join('\\')}</Text>
        <Text color={theme.colors.textDim}>v0.1.0</Text>
      </Box>
    </Box>
  );
};
