import React from 'react';
import { Box, Text, useStdout } from 'ink';
import { PulseSpinner } from './PulseSpinner.js';
import { theme } from '../theme.js';

interface StatusBarProps {
  model: string;
  mode?: string;
  workspaceName: string;
  tokenUsage: number;
  costUsd?: number;
  costUnknown?: boolean;
  contextTokens?: number;
  maxContextTokens?: number;
  elapsedTime: string;
  toolCalls: number;
  iterationsUsed?: number;
  iterationsLimit?: number;
  isProcessing?: boolean;
}

function formatCompactCount(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n);
}

function formatCost(costUsd: number, costUnknown: boolean): string {
  if (costUnknown && costUsd === 0) return 'cost ?';
  const base =
    costUsd === 0
      ? '$0.00'
      : costUsd < 0.01
        ? `$${costUsd.toFixed(4)}`
        : `$${costUsd.toFixed(2)}`;
  return costUnknown ? `~${base}+` : base;
}

function truncateText(text: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (text.length <= maxLen) return text;
  if (maxLen <= 3) return text.slice(0, maxLen);
  return `${text.slice(0, maxLen - 1)}…`;
}

export const StatusBar: React.FC<StatusBarProps> = React.memo(({
  workspaceName,
  tokenUsage,
  costUsd = 0,
  costUnknown = false,
  contextTokens = 0,
  maxContextTokens = 50000,
  elapsedTime,
  toolCalls,
  iterationsUsed = 0,
  iterationsLimit,
  model,
  mode = 'edit',
  isProcessing,
}) => {
  const { stdout } = useStdout();
  const termWidth = stdout?.columns || 80;
  const safeWidth = Math.max(20, termWidth - 1);
  const formattedTokens = formatCompactCount(tokenUsage);
  const formattedCost = formatCost(costUsd, costUnknown);
  const ctxPct =
    maxContextTokens > 0 ? Math.min(100, Math.round((contextTokens / maxContextTokens) * 100)) : 0;
  const ctxMeter = `ctx ${formatCompactCount(contextTokens)}/${formatCompactCount(maxContextTokens)} (${ctxPct}%)`;
  const iterMeter = iterationsLimit !== undefined ? `iter ${iterationsUsed}/${iterationsLimit}` : undefined;
  const iterAtOrNearLimit =
    iterationsLimit !== undefined && iterationsLimit > 0 && iterationsUsed >= iterationsLimit;

  const dot = theme.icons.dot;
  const tokensText = `${formattedTokens} tokens`;
  const callsText = `${toolCalls} calls`;

  // Compute compact right-side segments that fit inside safeWidth without wrapping
  const rightSegments: string[] = [
    ...(safeWidth >= 90 ? [ctxMeter] : []),
    ...(safeWidth >= 70 ? [tokensText] : []),
    formattedCost,
    elapsedTime,
    ...(iterMeter ? [iterMeter] : []),
    callsText,
  ];
  const hintLen = safeWidth >= 65 ? ' ctrl+p commands'.length : 0;
  const rightContentStr = rightSegments.join(` ${dot} `);
  const rightTotalLen = rightContentStr.length + hintLen;

  const rawWorkspace = workspaceName || process.cwd();
  const modeTag = `[${mode}]`;
  const spinnerLen = isProcessing ? 2 : 0;
  const minRightGap = 2;
  const leftBudget = Math.max(0, safeWidth - rightTotalLen - minRightGap - spinnerLen);

  // Allocate left budget to [mode] first, then model, then workspace
  let shownWorkspace = '';
  let shownModel = '';
  let shownMode = '';
  if (leftBudget >= modeTag.length) {
    shownMode = modeTag;
    const remaining = leftBudget - modeTag.length;
    if (remaining >= 6) {
      const wsBudget = Math.min(rawWorkspace.length, Math.max(4, Math.floor((remaining - 3) * 0.45)));
      shownWorkspace = truncateText(rawWorkspace, wsBudget);
      const modelBudget = remaining - (shownWorkspace ? shownWorkspace.length + 3 : 0) - 3;
      if (modelBudget >= 4) {
        shownModel = truncateText(model, modelBudget);
      }
    }
  }

  return (
    <Box
      justifyContent="space-between"
      width={safeWidth}
      borderStyle={theme.border.style}
      borderTop={true}
      borderBottom={false}
      borderLeft={false}
      borderRight={false}
      borderColor={theme.colors.border}
    >
      <Box flexShrink={1}>
        {isProcessing && (
          <Text color={theme.colors.warning}>
            <PulseSpinner />{' '}
          </Text>
        )}
        {shownWorkspace && (
          <>
            <Text color={theme.colors.textDim} wrap="truncate-end">{shownWorkspace}</Text>
            <Text color={theme.colors.textDim}> {dot} </Text>
          </>
        )}
        {shownMode && (
          <Text color={theme.colors.primary} wrap="truncate-end">{shownMode}</Text>
        )}
        {shownModel && (
          <>
            <Text color={theme.colors.textDim}> {dot} </Text>
            <Text color={theme.colors.textDim} wrap="truncate-end">{shownModel}</Text>
          </>
        )}
      </Box>
      <Box flexShrink={0} gap={1}>
        {safeWidth >= 90 && (
          <>
            <Text color={ctxPct >= 80 ? theme.colors.warning : theme.colors.textDim}>{ctxMeter}</Text>
            <Text color={theme.colors.textDim}>{dot}</Text>
          </>
        )}
        {safeWidth >= 70 && (
          <>
            <Text color={theme.colors.textDim}>{tokensText}</Text>
            <Text color={theme.colors.textDim}>{dot}</Text>
          </>
        )}
        <Text color={costUnknown ? theme.colors.warning : theme.colors.textDim}>{formattedCost}</Text>
        <Text color={theme.colors.textDim}>{dot}</Text>
        <Text color={theme.colors.textDim}>{elapsedTime}</Text>
        <Text color={theme.colors.textDim}>{dot}</Text>
        {iterMeter && (
          <>
            <Text color={iterAtOrNearLimit ? theme.colors.warning : theme.colors.textDim}>
              {iterMeter}
            </Text>
            <Text color={theme.colors.textDim}>{dot}</Text>
          </>
        )}
        <Text color={theme.colors.textDim}>{callsText}</Text>
        {safeWidth >= 65 && (
          <>
            <Text bold color={theme.colors.text}>
              ctrl+p
            </Text>
            <Text color={theme.colors.textDim}>commands</Text>
          </>
        )}
      </Box>
    </Box>
  );
});
