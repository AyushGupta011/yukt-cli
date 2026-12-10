import {
  GenerateRequest,
  GenerateResponse,
  StreamEvent,
  LLMProvider,
  ModelCapabilities,
  ProviderError,
  CancellationError,
} from '../types.js';
import { Message, ModelInfo, ToolCall } from '@yukt/shared';

type AnthropicContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string };

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | AnthropicContentBlock[];
}

function normalizeToolInput(args: unknown): Record<string, unknown> {
  if (!args) return {};
  if (typeof args === 'string') {
    try {
      const parsed: unknown = JSON.parse(args);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  if (typeof args === 'object' && !Array.isArray(args)) {
    return args as Record<string, unknown>;
  }
  return {};
}

export class AnthropicProvider implements LLMProvider {
  id = 'anthropic';
  name = 'Anthropic';
  private baseUrl: string;

  constructor(
    private apiKey: string,
    baseUrl = 'https://api.anthropic.com/v1',
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  async initialize(): Promise<void> {}

  async isAvailable(): Promise<boolean> {
    return !!this.apiKey;
  }

  async listModels(): Promise<ModelInfo[]> {
    return [
      'claude-3-5-sonnet-20241022',
      'claude-3-5-haiku-20241022',
      'claude-3-opus-20240229',
    ].map((id) => {
      const caps = this.getCapabilities(id);
      return {
        id,
        name: id,
        provider: this.id,
        contextWindow: caps.maxContextWindow,
        supportsTools: caps.supportsTools,
        supportsStreaming: caps.supportsStreaming,
        supportsVision: caps.supportsVision,
        supportsReasoning: caps.supportsReasoning,
        costTier: id.includes('haiku') ? 'low' : 'high',
      };
    });
  }

  getCapabilities(_model: string): ModelCapabilities {
    return {
      supportsTools: true,
      supportsStreaming: true,
      supportsVision: true,
      supportsReasoning: false,
      supportsJsonMode: false,
      maxContextWindow: 200000,
    };
  }

  private appendUserBlock(
    anthropicMessages: AnthropicMessage[],
    block: AnthropicContentBlock,
  ): void {
    const prev = anthropicMessages[anthropicMessages.length - 1];
    if (prev && prev.role === 'user') {
      if (typeof prev.content === 'string') {
        prev.content = [{ type: 'text', text: prev.content }, block];
      } else {
        prev.content.push(block);
      }
    } else {
      anthropicMessages.push({
        role: 'user',
        content: [block],
      });
    }
  }

  private mapMessages(messages: Message[]): { system: string; messages: AnthropicMessage[] } {
    let system = '';
    const anthropicMessages: AnthropicMessage[] = [];

    for (const msg of messages) {
      if (msg.role === 'system') {
        system += (system ? '\n' : '') + msg.content;
        continue;
      }

      if (msg.role === 'tool') {
        this.appendUserBlock(anthropicMessages, {
          type: 'tool_result',
          tool_use_id: msg.toolCallId || 'unknown',
          content: msg.content,
        });
        continue;
      }

      if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
        const content: AnthropicContentBlock[] = [];
        if (msg.content) content.push({ type: 'text', text: msg.content });
        for (const tc of msg.toolCalls) {
          content.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.name,
            input: normalizeToolInput(tc.arguments),
          });
        }
        anthropicMessages.push({ role: 'assistant', content });
        continue;
      }

      const role: 'user' | 'assistant' = msg.role === 'assistant' ? 'assistant' : 'user';
      const prev = anthropicMessages[anthropicMessages.length - 1];
      if (role === 'user' && prev && prev.role === 'user') {
        this.appendUserBlock(anthropicMessages, { type: 'text', text: msg.content });
      } else {
        anthropicMessages.push({ role, content: msg.content });
      }
    }

    return { system, messages: anthropicMessages };
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    const { system, messages } = this.mapMessages(request.messages);

    const payload: Record<string, unknown> = {
      model: request.model,
      system: system || undefined,
      messages,
      max_tokens: request.maxTokens || 4096,
      temperature: request.temperature,
      tools: request.tools?.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      })),
    };

    const res = await this.fetchWithRetry(`${this.baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: request.signal,
    });

    const data = (await res.json()) as {
      content?: Array<{
        type: string;
        text?: string;
        id?: string;
        name?: string;
        input?: Record<string, unknown>;
      }>;
      stop_reason?: string;
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    let content = '';
    const toolCalls: ToolCall[] = [];

    for (const block of data.content ?? []) {
      if (block.type === 'text' && block.text) {
        content += block.text;
      } else if (block.type === 'tool_use' && block.id && block.name) {
        toolCalls.push({
          id: block.id,
          name: block.name,
          arguments: normalizeToolInput(block.input),
        });
      }
    }

    const inputTokens = data.usage?.input_tokens ?? 0;
    const outputTokens = data.usage?.output_tokens ?? 0;

    return {
      content,
      toolCalls,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
      },
      finishReason:
        data.stop_reason === 'tool_use'
          ? 'tool_calls'
          : data.stop_reason === 'max_tokens'
            ? 'length'
            : 'stop',
      model: request.model,
      provider: this.id,
    };
  }

  async *stream(request: GenerateRequest): AsyncIterable<StreamEvent> {
    const { system, messages } = this.mapMessages(request.messages);

    const payload: Record<string, unknown> = {
      model: request.model,
      system: system || undefined,
      messages,
      max_tokens: request.maxTokens || 4096,
      temperature: request.temperature,
      stream: true,
      tools: request.tools?.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      })),
    };

    const res = await this.fetchWithRetry(`${this.baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: request.signal,
    });

    if (!res.body) throw new ProviderError('No response body', this.id, false);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const toolUseByIndex = new Map<number, { id: string; name: string }>();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data: ')) continue;
          const dataStr = trimmed.slice(6).trim();
          if (!dataStr) continue;

          try {
            const event = JSON.parse(dataStr) as {
              type: string;
              index?: number;
              message?: { usage?: { input_tokens?: number } };
              content_block?: { type: string; id?: string; name?: string };
              delta?: { type: string; text?: string; partial_json?: string };
              usage?: { output_tokens?: number };
            };

            switch (event.type) {
              case 'message_start': {
                const inTok = event.message?.usage?.input_tokens ?? 0;
                yield {
                  type: 'usage',
                  usage: { inputTokens: inTok, outputTokens: 0, totalTokens: inTok },
                };
                break;
              }
              case 'content_block_start':
                if (
                  event.content_block?.type === 'tool_use' &&
                  event.content_block.id &&
                  event.content_block.name
                ) {
                  const blockIndex = event.index ?? 0;
                  const meta = {
                    id: event.content_block.id,
                    name: event.content_block.name,
                  };
                  toolUseByIndex.set(blockIndex, meta);
                  yield {
                    type: 'tool_call_start',
                    toolCall: {
                      id: meta.id,
                      index: blockIndex,
                      name: meta.name,
                      arguments: {},
                    },
                  };
                }
                break;
              case 'content_block_delta':
                if (event.delta?.type === 'text_delta' && event.delta.text !== undefined) {
                  yield { type: 'content', content: event.delta.text };
                } else if (
                  event.delta?.type === 'input_json_delta' &&
                  event.delta.partial_json !== undefined
                ) {
                  const blockIndex = event.index ?? 0;
                  const meta = toolUseByIndex.get(blockIndex);
                  yield {
                    type: 'tool_call_delta',
                    toolCall: {
                      id: meta?.id,
                      index: blockIndex,
                      name: meta?.name,
                      arguments: event.delta.partial_json,
                    },
                  };
                }
                break;
              case 'message_delta':
                if (event.usage) {
                  const outTok = event.usage.output_tokens ?? 0;
                  yield {
                    type: 'usage',
                    usage: { inputTokens: 0, outputTokens: outTok, totalTokens: outTok },
                  };
                }
                break;
              case 'message_stop':
                yield { type: 'done' };
                break;
            }
          } catch {
            // Ignore incomplete SSE chunks
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  private async fetchWithRetry(url: string, options: RequestInit): Promise<Response> {
    try {
      const response = await fetch(url, options);
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new ProviderError(
          `HTTP ${response.status}: ${text}`,
          this.id,
          response.status === 429 || response.status >= 500,
        );
      }
      return response;
    } catch (error: unknown) {
      if (error instanceof Error && error.name === 'AbortError') throw new CancellationError();
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(`Network error: ${String(error)}`, this.id, true);
    }
  }
}
