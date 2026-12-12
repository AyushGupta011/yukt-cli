import React, { useState, useEffect } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import { CommandPalette, COMMANDS } from './CommandPalette.js';
import { theme } from '../theme.js';

interface InputPromptProps {
  onSubmit: (text: string) => void;
  isDisabled?: boolean;
  activeModel?: string;
  activeAgent?: string;
  onSwitchAgent?: () => void;
}

const getModelDisplayName = (m?: string): string => {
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

export const InputPrompt: React.FC<InputPromptProps> = ({
  onSubmit,
  isDisabled,
  activeModel,
  activeAgent,
  onSwitchAgent,
}) => {
  const [value, setValue] = useState('');
  const [cursorOffset, setCursorOffset] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const isCommandMode = value.startsWith('/');
  const filteredCommands = isCommandMode
    ? COMMANDS.filter((cmd) => cmd.value.startsWith(value))
    : [];

  useEffect(() => {
    setSelectedIndex(0);
  }, [value]);

  useEffect(() => {
    setCursorOffset((prev) => Math.max(0, Math.min(prev, value.length)));
  }, [value]);

  const handleSubmit = () => {
    if (isDisabled) return;

    if (isCommandMode && filteredCommands.length > 0) {
      const selected = filteredCommands[selectedIndex];
      if (selected) {
        if (selected.value === value) {
          onSubmit(value);
          setValue('');
          setCursorOffset(0);
        } else {
          const next = selected.value + ' ';
          setValue(next);
          setCursorOffset(next.length);
        }
        return;
      }
    }

    if (value.trim()) {
      onSubmit(value.trim());
      setValue('');
      setCursorOffset(0);
    }
  };

  useInput(
    (input, key) => {
      if (isDisabled) return;

      // Switch agents with Tab or Ctrl+T
      if ((key.tab || (key.ctrl && input && input.toLowerCase() === 't')) && onSwitchAgent) {
        onSwitchAgent();
        return;
      }

      // Ctrl+P for command palette
      if (key.ctrl && input && input.toLowerCase() === 'p') {
        if (!isCommandMode) {
          const next = '/' + value;
          setValue(next);
          setCursorOffset((prev) => prev + 1);
        }
        return;
      }

      if (key.return) {
        handleSubmit();
        return;
      }

      if (key.upArrow) {
        if (isCommandMode && filteredCommands.length > 0) {
          setSelectedIndex((prev) => Math.max(0, prev - 1));
        }
        return;
      }

      if (key.downArrow) {
        if (isCommandMode && filteredCommands.length > 0) {
          setSelectedIndex((prev) => Math.min(filteredCommands.length - 1, prev + 1));
        }
        return;
      }

      if (key.leftArrow) {
        setCursorOffset((prev) => Math.max(0, prev - 1));
        return;
      }

      if (key.rightArrow) {
        setCursorOffset((prev) => Math.min(value.length, prev + 1));
        return;
      }

      if (key.backspace || key.delete) {
        if (cursorOffset > 0) {
          const next = value.slice(0, cursorOffset - 1) + value.slice(cursorOffset);
          setValue(next);
          setCursorOffset(cursorOffset - 1);
        }
        return;
      }

      if (key.escape || key.ctrl || key.meta || !input) {
        return;
      }

      // Normalize pasted newlines to spaces for the single-line prompt
      const cleanInput = input.replace(/[\r\n]+/g, ' ');
      if (!cleanInput) return;

      const next = value.slice(0, cursorOffset) + cleanInput + value.slice(cursorOffset);
      setValue(next);
      setCursorOffset(cursorOffset + cleanInput.length);
    },
    { isActive: !isDisabled },
  );

  const placeholderText = isDisabled ? 'Processing...' : '"Fix a TODO in the codebase"';
  const agentStr = activeAgent || 'code native';
  const modelStr = getModelDisplayName(activeModel);

  const { stdout } = useStdout();
  const termWidth = stdout?.columns || 80;
  const safeWidth = Math.max(28, termWidth - 8);

  const firstLineContent = ' Ask anything... ';
  const availableInputWidth = Math.max(8, safeWidth - 1 - firstLineContent.length);

  // Mask raw API key argument in `/connect <provider> <secret>` while keeping `${ENV_VAR}` readable
  const maskConnectSecret = (raw: string): string => {
    const match = /^(\/connect\s+\S+\s+)([^\s$]\S*)(.*)$/i.exec(raw);
    if (!match) return raw;
    return `${match[1]}${'*'.repeat(match[2]!.length)}${match[3] ?? ''}`;
  };
  const displayValue = maskConnectSecret(value);

  // Keep the cursor visible within a single-line sliding window
  const clampedCursor = Math.max(0, Math.min(cursorOffset, displayValue.length));
  const maxContentCols = availableInputWidth;
  let windowStart = 0;
  if (clampedCursor >= maxContentCols) {
    windowStart = clampedCursor - maxContentCols + 1;
  }
  const visibleText = displayValue.slice(windowStart, windowStart + maxContentCols);
  const relCursor = clampedCursor - windowStart;

  let renderedLength: number;
  let beforeCursor = '';
  let cursorChar = ' ';
  let afterCursor = '';

  if (value.length > 0) {
    beforeCursor = visibleText.slice(0, relCursor);
    if (relCursor < visibleText.length) {
      cursorChar = visibleText[relCursor] ?? ' ';
      afterCursor = visibleText.slice(relCursor + 1);
      renderedLength = visibleText.length;
    } else {
      cursorChar = ' ';
      afterCursor = '';
      renderedLength = visibleText.length + 1;
    }
  } else {
    renderedLength = Math.min(placeholderText.length, availableInputWidth);
  }

  const padding1 = Math.max(0, availableInputWidth - renderedLength);

  const statusStr = isDisabled ? 'running' : 'idle';
  const statusPrefix = ` ${agentStr} ${theme.icons.dot} ${modelStr} ${theme.icons.dot} `;
  const statusTotal = statusPrefix.length + statusStr.length;
  const padding2 = Math.max(0, safeWidth - 1 - statusTotal);

  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!isDisabled) return;
    const interval = setInterval(() => setTick((t) => t + 1), 80);
    return () => clearInterval(interval);
  }, [isDisabled]);

  const getBorderColor = (lineIndex: number) => {
    if (!isDisabled) return theme.colors.primary;
    const activeLine = tick % 10;
    const pos = activeLine < 5 ? activeLine : 9 - activeLine;
    return lineIndex === pos ? theme.colors.text : theme.colors.primary;
  };

  const emptyLine = ' '.repeat(Math.max(1, safeWidth - 1));

  const renderAnimation = () => {
    if (!isDisabled) {
      return (
        <>
          <Text color={theme.colors.primary}>■■■■■■</Text>··
        </>
      );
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
    <Box marginY={1} flexDirection="column" flexShrink={0}>
      {isCommandMode && filteredCommands.length > 0 && (
        <Box marginBottom={1} flexShrink={0}>
          <CommandPalette options={filteredCommands} selectedIndex={selectedIndex} />
        </Box>
      )}

      {/* Dark background block with blue border */}
      <Box flexDirection="column" flexShrink={0}>
        {/* Line 0: Top padding */}
        <Box flexDirection="row" flexShrink={0}>
          <Text color={getBorderColor(0)}>▌</Text>
          <Text backgroundColor={theme.colors.surface}>{emptyLine}</Text>
        </Box>

        {/* Line 1: Input */}
        <Box flexDirection="row" flexShrink={0}>
          <Text color={getBorderColor(1)}>▌</Text>
          <Text backgroundColor={theme.colors.surface} color={theme.colors.textDim}>
            {firstLineContent}
          </Text>
          {value.length > 0 ? (
            <>
              {beforeCursor.length > 0 && (
                <Text backgroundColor={theme.colors.surface} color={theme.colors.text}>
                  {beforeCursor}
                </Text>
              )}
              {!isDisabled && (
                <Text backgroundColor={theme.colors.primary} color="black">
                  {cursorChar}
                </Text>
              )}
              {afterCursor.length > 0 && (
                <Text backgroundColor={theme.colors.surface} color={theme.colors.text}>
                  {afterCursor}
                </Text>
              )}
            </>
          ) : !isDisabled ? (
            <>
              <Text backgroundColor={theme.colors.primary} color="black">
                {placeholderText[0] ?? ' '}
              </Text>
              <Text backgroundColor={theme.colors.surface} color={theme.colors.textDim}>
                {placeholderText.slice(1, availableInputWidth)}
              </Text>
            </>
          ) : (
            <Text backgroundColor={theme.colors.surface} color={theme.colors.textDim}>
              {placeholderText.slice(0, availableInputWidth)}
            </Text>
          )}
          {padding1 > 0 && (
            <Text backgroundColor={theme.colors.surface}>{' '.repeat(padding1)}</Text>
          )}
        </Box>

        {/* Line 2: Middle padding */}
        <Box flexDirection="row" flexShrink={0}>
          <Text color={getBorderColor(2)}>▌</Text>
          <Text backgroundColor={theme.colors.surface}>{emptyLine}</Text>
        </Box>

        {/* Line 3: Status */}
        <Box flexDirection="row" flexShrink={0}>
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
          {padding2 > 0 && (
            <Text backgroundColor={theme.colors.surface}>{' '.repeat(padding2)}</Text>
          )}
        </Box>

        {/* Line 4: Bottom padding */}
        <Box flexDirection="row" flexShrink={0}>
          <Text color={getBorderColor(4)}>▌</Text>
          <Text backgroundColor={theme.colors.surface}>{emptyLine}</Text>
        </Box>
      </Box>

      {/* Footer row */}
      <Box flexDirection="row" justifyContent="space-between" marginTop={1} flexShrink={0}>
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
