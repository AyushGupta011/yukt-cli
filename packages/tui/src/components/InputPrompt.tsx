import React, { useState, useEffect } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import TextInput from 'ink-text-input';
import { CommandPalette, COMMANDS } from './CommandPalette.js';
import { theme } from '../theme.js';

interface InputPromptProps {
  onSubmit: (text: string) => void;
  isDisabled?: boolean;
  activeModel?: string;
  activeAgent?: string;
  onSwitchAgent?: () => void;
}

export const InputPrompt: React.FC<InputPromptProps> = ({ onSubmit, isDisabled, activeModel, activeAgent, onSwitchAgent }) => {
  const [value, setValue] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const isCommandMode = value.startsWith('/');
  const filteredCommands = isCommandMode
    ? COMMANDS.filter(cmd => cmd.value.startsWith(value))
    : [];

  useEffect(() => {
    setSelectedIndex(0);
  }, [value]);

  useInput((input, key) => {
    // Switch agents with Tab or Ctrl+T
    if ((key.tab || (key.ctrl && input && input.toLowerCase() === 't')) && onSwitchAgent && !isDisabled) {
      onSwitchAgent();
      return;
    }

    // Ctrl+P for command palette
    if (key.ctrl && input && input.toLowerCase() === 'p' && !isDisabled) {
      if (!isCommandMode) {
        setValue('/' + value);
      }
      return;
    }

    if (!isCommandMode || filteredCommands.length === 0 || isDisabled) return;

    if (key.upArrow) {
      setSelectedIndex(prev => Math.max(0, prev - 1));
    }
    if (key.downArrow) {
      setSelectedIndex(prev => Math.min(filteredCommands.length - 1, prev + 1));
    }
  }, { isActive: true });

  const handleSubmit = () => {
    if (isDisabled) return;
    
    if (isCommandMode && filteredCommands.length > 0) {
      const selected = filteredCommands[selectedIndex];
      if (selected) {
        if (selected.value === value) {
          onSubmit(value);
          setValue('');
        } else {
          setValue(selected.value + ' ');
        }
        return;
      }
    }
    
    if (value.trim()) {
      onSubmit(value.trim());
      setValue('');
    }
  };

  const placeholderText = isDisabled ? 'Processing...' : '"Fix a TODO in the codebase"';
  
  const agentStr = activeAgent || 'code native';
  const getModelDisplayName = (m?: string) => {
    switch (m) {
      case 'auto':
      case 'gpt-oss-120b':
        return 'GPT-OSS-120B Nvidia';
      case 'gemini-2.5':
        return 'Gemini 2.5 Flash';
      case 'claude-3.5':
        return 'Claude 3.5 Sonnet';
      default:
        return m || 'GPT-OSS-120B Nvidia';
    }
  };
  const modelStr = getModelDisplayName(activeModel);

  const { stdout } = useStdout();
  const termWidth = stdout?.columns || 80;
  const safeWidth = termWidth - 8; // Extra buffer to prevent wrapping when cursor is rendered

  const firstLineContent = ` Ask anything... `;
  // Add 1 to inputLength to account for ink-text-input's cursor char
  const inputLength = (value.length > 0 ? value.length + 1 : placeholderText.length);
  const padding1 = Math.max(0, safeWidth - 2 - firstLineContent.length - inputLength);

  const statusStr = isDisabled ? 'running' : 'idle';
  // " Build • GPT-OSS-120B Nvidia • high"
  const secondLineLength = 1 + agentStr.length + 3 + modelStr.length + 3 + statusStr.length;
  const padding2 = Math.max(0, safeWidth - 2 - secondLineLength);

  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!isDisabled) return;
    const interval = setInterval(() => setTick(t => t + 1), 80);
    return () => clearInterval(interval);
  }, [isDisabled]);

  const getBorderColor = (lineIndex: number) => {
    if (!isDisabled) return theme.colors.primary;
    const activeLine = tick % 10;
    const pos = activeLine < 5 ? activeLine : 9 - activeLine;
    return lineIndex === pos ? theme.colors.text : theme.colors.primary;
  };

  const emptyLine = ' '.repeat(safeWidth - 1);

  const renderAnimation = () => {
    if (!isDisabled) {
      return <><Text color={theme.colors.primary}>■■■■■■</Text>··</>;
    }
    const width = 8;
    const pos = tick % width;
    let str = '';
    for (let i = 0; i < width; i++) {
      if (i === pos || i === (pos + 1) % width) str += '▅';
      else if (i === (pos - 1 + width) % width || i === (pos + 2) % width) str += '▃';
      else str += '.';
    }
    return <Text color={theme.colors.primary}>{str}</Text>;
  };

  return (
    <Box marginY={1} flexDirection="column">
      {isCommandMode && filteredCommands.length > 0 && (
        <Box marginBottom={1}>
          <CommandPalette options={filteredCommands} selectedIndex={selectedIndex} />
        </Box>
      )}
      
      {/* Dark background block with blue border */}
      <Box flexDirection="column">
        {/* Line 0: Top padding */}
        <Box flexDirection="row">
          <Text color={getBorderColor(0)}>▌</Text>
          <Text backgroundColor={theme.colors.surface}>{emptyLine}</Text>
        </Box>

        {/* Line 1: Input */}
        <Box flexDirection="row">
          <Text color={getBorderColor(1)}>▌</Text>
          <Text backgroundColor={theme.colors.surface} color={theme.colors.textDim}>
            {firstLineContent}
          </Text>
          <Text backgroundColor={theme.colors.surface} color={theme.colors.text}>
            {!isDisabled ? (
              <TextInput
                value={value}
                onChange={setValue}
                onSubmit={handleSubmit}
                placeholder={placeholderText}
              />
            ) : (
              <Text color={theme.colors.textDim}>{placeholderText}</Text>
            )}
          </Text>
          <Text backgroundColor={theme.colors.surface}>
            {' '.repeat(padding1)}
          </Text>
        </Box>

        {/* Line 2: Middle padding */}
        <Box flexDirection="row">
          <Text color={getBorderColor(2)}>▌</Text>
          <Text backgroundColor={theme.colors.surface}>{emptyLine}</Text>
        </Box>

        {/* Line 3: Status */}
        <Box flexDirection="row">
          <Text color={getBorderColor(3)}>▌</Text>
          <Text backgroundColor={theme.colors.surface} color={theme.colors.primary}>
            {` ${agentStr} `}
          </Text>
          <Text backgroundColor={theme.colors.surface} color={theme.colors.textDim}>
            {`${theme.icons.dot} ${modelStr} ${theme.icons.dot} `}
          </Text>
          <Text backgroundColor={theme.colors.surface} color={theme.colors.warning} bold>
            {statusStr}
          </Text>
          <Text backgroundColor={theme.colors.surface}>
            {' '.repeat(padding2)}
          </Text>
        </Box>

        {/* Line 4: Bottom padding */}
        <Box flexDirection="row">
          <Text color={getBorderColor(4)}>▌</Text>
          <Text backgroundColor={theme.colors.surface}>{emptyLine}</Text>
        </Box>
      </Box>

      {/* Footer row */}
      <Box flexDirection="row" justifyContent="space-between" marginTop={1}>
        <Text color={theme.colors.textDim}>
          {renderAnimation()}  esc interrupt
        </Text>
        <Text color={theme.colors.textDim}>
          <Text bold color={theme.colors.text}>tab</Text> agents  <Text bold color={theme.colors.text}>ctrl+p</Text> commands
        </Text>
      </Box>
    </Box>
  );
};
