import type { Message } from '@yukt/shared';
import { countMessagesTokens, countTokens } from './token-counter.js';

export const CLEARED_TOOL_OUTPUT_PREFIX = '[tool output cleared';

export interface CompactOptions {
  messages: ReadonlyArray<Message>;
  systemPrompt: string;
  maxTokens: number;
  thresholdRatio?: number;
  keepRecentMessages?: number;
  model?: string;
  force?: boolean;
  previousSummary?: string;
  summarize?: (olderMessages: ReadonlyArray<Message>, previousSummary?: string) => Promise<string>;
}

export interface CompactResult {
  compacted: boolean;
  messages: Message[];
  summary?: string;
  beforeTokens: number;
  afterTokens: number;
  clearedToolOutputs: number;
  summarizedCount: number;
}

/**
 * Groups messages into pair-safe turns so an assistant message with `toolCalls`
 * and all of its subsequent `tool` result messages stay together atomically.
 */
export function groupTurnsPairSafe(messages: ReadonlyArray<Message>): Message[][] {
  const groups: Message[][] = [];
  let i = 0;

  while (i < messages.length) {
    const msg = messages[i]!;
    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      const expectedIds = new Set(msg.toolCalls.map((tc) => tc.id));
      const group: Message[] = [msg];
      let j = i + 1;
      while (j < messages.length) {
        const next = messages[j]!;
        if (next.role === 'tool' && (!next.toolCallId || expectedIds.has(next.toolCallId))) {
          group.push(next);
          j++;
          continue;
        }
        break;
      }
      groups.push(group);
      i = j;
      continue;
    }

    groups.push([msg]);
    i++;
  }

  return groups;
}

function buildFallbackSummary(olderMessages: ReadonlyArray<Message>, previousSummary?: string): string {
  const lines: string[] = [];
  if (previousSummary) {
    lines.push(previousSummary.replace(/^Previous Conversation Summary:\s*/i, '').trim());
  }
  for (const msg of olderMessages) {
    if (msg.role === 'user') {
      lines.push(`User: ${msg.content.slice(0, 160).replace(/\s+/g, ' ')}`);
    } else if (msg.role === 'assistant') {
      const toolNames = msg.toolCalls?.map((tc) => tc.name).join(', ');
      const snippet = msg.content.slice(0, 140).replace(/\s+/g, ' ');
      if (toolNames && snippet) {
        lines.push(`Assistant (${toolNames}): ${snippet}`);
      } else if (toolNames) {
        lines.push(`Assistant called tools: ${toolNames}`);
      } else if (snippet) {
        lines.push(`Assistant: ${snippet}`);
      }
    }
  }
  return lines.slice(-12).join('\n');
}

export async function compactMessages(options: CompactOptions): Promise<CompactResult> {
  const thresholdRatio = options.thresholdRatio ?? 0.8;
  const keepRecentMessages = Math.max(1, options.keepRecentMessages ?? 6);
  const thresholdTokens = Math.floor(options.maxTokens * thresholdRatio);
  const sysTokens = countTokens(options.systemPrompt, options.model);
  const beforeTokens = sysTokens + countMessagesTokens(options.messages, options.model);

  if (!options.force && beforeTokens <= thresholdTokens) {
    return {
      compacted: false,
      messages: [...options.messages],
      beforeTokens,
      afterTokens: beforeTokens,
      clearedToolOutputs: 0,
      summarizedCount: 0,
    };
  }

  const groups = groupTurnsPairSafe(options.messages);
  if (groups.length <= 1) {
    // Only one atomic turn exists; cannot split or drop it without breaking tool pairing
    return {
      compacted: false,
      messages: [...options.messages],
      beforeTokens,
      afterTokens: beforeTokens,
      clearedToolOutputs: 0,
      summarizedCount: 0,
    };
  }

  // Pick a pair-safe split index keeping >= keepRecentMessages in tail, while leaving >= 1 group in older if possible
  const tailGroups: Message[][] = [];
  let recentCount = 0;
  let splitGroupIdx = groups.length;

  for (let g = groups.length - 1; g >= 1; g--) {
    const grp = groups[g]!;
    tailGroups.unshift(grp);
    recentCount += grp.length;
    splitGroupIdx = g;
    if (recentCount >= keepRecentMessages) {
      break;
    }
  }

  const olderGroups = groups.slice(0, splitGroupIdx);
  const olderMessages = olderGroups.flat();
  const recentMessages = tailGroups.flat();

  // Pass 1: clear old tool outputs first
  let clearedToolOutputs = 0;
  const clearedOlder = olderMessages.map((msg): Message => {
    if (
      msg.role === 'tool' &&
      msg.content.length > 64 &&
      !msg.content.startsWith(CLEARED_TOOL_OUTPUT_PREFIX)
    ) {
      clearedToolOutputs++;
      return {
        ...msg,
        content: `${CLEARED_TOOL_OUTPUT_PREFIX} (${msg.content.length} chars) during context compaction]`,
      };
    }
    return msg;
  });

  const combinedAfterClear = [...clearedOlder, ...recentMessages];
  const tokensAfterClear = sysTokens + countMessagesTokens(combinedAfterClear, options.model);

  if (!options.force && tokensAfterClear <= thresholdTokens && clearedToolOutputs > 0) {
    return {
      compacted: true,
      messages: combinedAfterClear,
      summary: options.previousSummary,
      beforeTokens,
      afterTokens: tokensAfterClear,
      clearedToolOutputs,
      summarizedCount: 0,
    };
  }

  if (olderMessages.length === 0) {
    return {
      compacted: clearedToolOutputs > 0,
      messages: combinedAfterClear,
      summary: options.previousSummary,
      beforeTokens,
      afterTokens: tokensAfterClear,
      clearedToolOutputs,
      summarizedCount: 0,
    };
  }

  // Pass 2: summarize older history, keeping recentMessages raw
  const summaryText = options.summarize
    ? await options.summarize(clearedOlder, options.previousSummary)
    : buildFallbackSummary(clearedOlder, options.previousSummary);

  const summaryOverhead = countTokens(`Previous Conversation Summary:\n${summaryText}`, options.model);
  const afterTokens = sysTokens + summaryOverhead + countMessagesTokens(recentMessages, options.model);

  return {
    compacted: true,
    messages: recentMessages,
    summary: summaryText,
    beforeTokens,
    afterTokens,
    clearedToolOutputs,
    summarizedCount: olderMessages.length,
  };
}
