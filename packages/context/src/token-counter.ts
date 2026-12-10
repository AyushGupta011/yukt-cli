import { getEncoding, encodingForModel, type Tiktoken, type TiktokenModel } from 'js-tiktoken';
import type { Message } from '@yukt/shared';

const encoderCache = new Map<string, Tiktoken>();

function getEncoder(model?: string): Tiktoken | undefined {
  const cacheKey = model || 'cl100k_base';
  const existing = encoderCache.get(cacheKey);
  if (existing) return existing;

  try {
    let enc: Tiktoken;
    if (model) {
      try {
        enc = encodingForModel(model as TiktokenModel);
      } catch {
        enc = getEncoding('cl100k_base');
      }
    } else {
      enc = getEncoding('cl100k_base');
    }
    encoderCache.set(cacheKey, enc);
    return enc;
  } catch {
    return undefined;
  }
}

export function countTokens(text: string, model?: string): number {
  if (!text) return 0;
  const enc = getEncoder(model);
  if (!enc) {
    return Math.ceil(text.length / 4);
  }
  return enc.encode(text).length;
}

export function countMessageTokens(message: Message, model?: string): number {
  let total = 4; // per-message framing overhead
  total += countTokens(message.role, model);
  total += countTokens(message.content || '', model);
  if (message.toolCallId) {
    total += countTokens(message.toolCallId, model);
  }
  if (message.toolCalls && message.toolCalls.length > 0) {
    for (const tc of message.toolCalls) {
      total += 4;
      total += countTokens(tc.name, model);
      total += countTokens(
        typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments || {}),
        model,
      );
    }
  }
  return total;
}

export function countMessagesTokens(messages: ReadonlyArray<Message>, model?: string): number {
  let sum = 0;
  for (const msg of messages) {
    sum += countMessageTokens(msg, model);
  }
  return sum;
}
