import React, { useMemo, useState } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import { renderMarkdown } from '../renderer.js';
import { theme } from '../theme.js';

interface StreamingOutputProps {
  content: string;
  isStreaming: boolean;
}

export const StreamingOutput: React.FC<StreamingOutputProps> = React.memo(({ content, isStreaming }) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const { stdout } = useStdout();

  useInput((input, key) => {
    if (isStreaming && (input.toLowerCase() === 'v' || key.return)) {
      setIsExpanded(prev => !prev);
    }
  });

  const maxPreviewLines = Math.max(4, Math.min(10, Math.floor((stdout?.rows || 24) / 3)));
  const renderedMarkdown = useMemo(() => {
    if (!isExpanded || !content) return '';
    const rendered = renderMarkdown(content);
    const lines = rendered.split('\n');
    if (lines.length <= maxPreviewLines) return rendered;
    return ['…', ...lines.slice(-maxPreviewLines)].join('\n');
  }, [isExpanded, content, maxPreviewLines]);

  if (!content && !isStreaming) return null;

  return (
    <Box flexDirection="column" marginY={theme.spacing.sectionGap} paddingRight={2}>
      <Box marginBottom={0}>
        <Text color={theme.colors.primary}>
          {theme.icons.thinking} Assistant is thinking... <Text color={theme.colors.textDim}>(Press 'v' or Enter to {isExpanded ? 'hide' : 'view'} details)</Text>
        </Text>
      </Box>
      {isExpanded && (
        <Box
          borderStyle={theme.border.style}
          borderColor={theme.colors.borderAccent}
          paddingX={theme.spacing.containerPadX}
          flexDirection="column"
        >
          <Text>{renderedMarkdown}</Text>
          {isStreaming && <Text color={theme.colors.textDim}> █</Text>}
        </Box>
      )}
    </Box>
  );
});
