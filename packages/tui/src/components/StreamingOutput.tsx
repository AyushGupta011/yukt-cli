import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { renderMarkdown } from '../renderer.js';
import { theme } from '../theme.js';

interface StreamingOutputProps {
  content: string;
  isStreaming: boolean;
}

export const StreamingOutput: React.FC<StreamingOutputProps> = ({ content, isStreaming }) => {
  const [isExpanded, setIsExpanded] = useState(false);

  useInput((input, key) => {
    if (isStreaming && (input.toLowerCase() === 'v' || key.return)) {
      setIsExpanded(prev => !prev);
    }
  });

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
          <Text>{renderMarkdown(content)}</Text>
          {isStreaming && <Text color={theme.colors.textDim}> █</Text>}
        </Box>
      )}
    </Box>
  );
};
