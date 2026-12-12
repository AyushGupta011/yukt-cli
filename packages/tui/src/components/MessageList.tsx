import React from 'react';
import { Box, Text, useStdout } from 'ink';
import { renderMarkdown } from '../renderer.js';
import { theme } from '../theme.js';

export interface Message {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  agent?: string;
  model?: string;
}

interface MessageListProps {
  messages: Message[];
  activeAgent?: string;
  activeModel?: string;
}

export const MessageList: React.FC<MessageListProps> = ({ messages, activeAgent, activeModel }) => {
  const { stdout } = useStdout();
  const termWidth = (stdout?.columns || 80) - 2; // minus bar + margin

  const agentStr = activeAgent || 'code native';
  const getModelDisplayName = (m?: string) => {
    switch (m) {
      case undefined:
      case '':
      case 'auto':
      case 'default':
        return 'auto';
      case 'gpt-oss-120b':
        return 'GPT-OSS-120B Nvidia';
      case 'gemini-2.5':
        return 'Gemini 2.5 Flash';
      case 'claude-3.5':
        return 'Claude 3.5 Sonnet';
      default:
        return m;
    }
  };

  return (
    <Box flexDirection="column" marginY={theme.spacing.sectionGap}>
      {messages.map((msg) => {
        if (msg.role === 'user') {
          const msgAgentStr = msg.agent || agentStr;
          const msgModelStr = getModelDisplayName(msg.model ?? activeModel);
          const lines = msg.content.split('\n');
          const safeWidth = Math.max(20, termWidth - 4); // Buffer for scrollbars
          const contentWidth = Math.max(10, safeWidth - 1); // 1 for the left border char
          const emptyLine = ' '.repeat(contentWidth);
          return (
            <Box key={msg.id} flexDirection="column" marginBottom={1}>
              <Box flexDirection="row">
                <Box flexDirection="column">
                  <Text color={theme.colors.primary}>▌</Text>
                  {lines.map((_, i) => <Text key={`b-${i}`} color={theme.colors.primary}>▌</Text>)}
                  <Text color={theme.colors.primary}>▌</Text>
                </Box>
                <Box flexDirection="column">
                  <Text backgroundColor={theme.colors.surface}>{emptyLine}</Text>
                  {lines.map((line, i) => {
                    const paddedLine = ` ${line}`;
                    const padding = Math.max(0, contentWidth - paddedLine.length);
                    return (
                      <Text key={i} backgroundColor={theme.colors.surface} color={theme.colors.text}>
                        {paddedLine + ' '.repeat(padding)}
                      </Text>
                    );
                  })}
                  <Text backgroundColor={theme.colors.surface}>{emptyLine}</Text>
                </Box>
              </Box>
              <Box marginTop={1}>
                <Text color={theme.colors.textDim}>
                  <Text color={theme.colors.primary}>▣</Text> {msgAgentStr} {theme.icons.dot} {msgModelStr}
                </Text>
              </Box>
            </Box>
          );
        }
        
        if (msg.role === 'assistant') {
          return (
            <Box key={msg.id} flexDirection="column" marginBottom={1}>
              <Box paddingX={theme.spacing.containerPadX} flexDirection="column">
                <Text>{renderMarkdown(msg.content)}</Text>
              </Box>
            </Box>
          );
        }

        return (
          <Box key={msg.id} flexDirection="column" marginBottom={1}>
            <Text bold color={theme.colors.textDim}>System</Text>
            <Box paddingLeft={2}>
              <Text>{renderMarkdown(msg.content)}</Text>
            </Box>
          </Box>
        );
      })}
    </Box>
  );
};
