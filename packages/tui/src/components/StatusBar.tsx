import React from 'react';
import { Box, Text, useStdout } from 'ink';
import Spinner from 'ink-spinner';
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

export const StatusBar: React.FC<StatusBarProps> = ({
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
  const formattedTokens = formatCompactCount(tokenUsage);
  const formattedCost = formatCost(costUsd, costUnknown);
  const ctxPct =
    maxContextTokens > 0 ? Math.min(100, Math.round((contextTokens / maxContextTokens) * 100)) : 0;
  const ctxMeter = `ctx ${formatCompactCount(contextTokens)}/${formatCompactCount(maxContextTokens)} (${ctxPct}%)`;
  const iterMeter = iterationsLimit !== undefined ? `iter ${iterationsUsed}/${iterationsLimit}` : undefined;
  const iterAtOrNearLimit =
    iterationsLimit !== undefined && iterationsLimit > 0 && iterationsUsed >= iterationsLimit;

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
        {isProcessing && (
          <Text color={theme.colors.warning}>
            <Spinner type="dots" />{' '}
          </Text>
        )}
        <Text color={theme.colors.textDim}>{workspaceName || process.cwd()}</Text>
        <Text color={theme.colors.textDim}> {theme.icons.dot} </Text>
        <Text color={theme.colors.primary}>[{mode}]</Text>
        <Text color={theme.colors.textDim}> {theme.icons.dot} </Text>
        <Text color={theme.colors.textDim}>{model}</Text>
      </Box>
      <Box gap={1}>
        <Text color={ctxPct >= 80 ? theme.colors.warning : theme.colors.textDim}>{ctxMeter}</Text>
        <Text color={theme.colors.textDim}>{theme.icons.dot}</Text>
        <Text color={theme.colors.textDim}>{formattedTokens} tokens</Text>
        <Text color={theme.colors.textDim}>{theme.icons.dot}</Text>
        <Text color={costUnknown ? theme.colors.warning : theme.colors.textDim}>{formattedCost}</Text>
        <Text color={theme.colors.textDim}>{theme.icons.dot}</Text>
        <Text color={theme.colors.textDim}>{elapsedTime}</Text>
        <Text color={theme.colors.textDim}>{theme.icons.dot}</Text>
        {iterMeter && (
          <>
            <Text color={iterAtOrNearLimit ? theme.colors.warning : theme.colors.textDim}>
              {iterMeter}
            </Text>
            <Text color={theme.colors.textDim}>{theme.icons.dot}</Text>
          </>
        )}
        <Text color={theme.colors.textDim}>{toolCalls} calls</Text>
        <Text bold color={theme.colors.text}>
          ctrl+p
        </Text>
        <Text color={theme.colors.textDim}>commands</Text>
      </Box>
    </Box>
  );
};
