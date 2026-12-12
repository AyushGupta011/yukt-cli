import { Message, ModelInfo, ToolCall } from '@yukt/shared';
import {
  GenerateRequest,
  GenerateResponse,
  StreamEvent,
  LLMProvider,
  ModelCapabilities,
  ProviderError,
  ToolDefinition,
} from '../types.js';
import { fetchWithRetry, HttpTransportOptions } from '../http-transport.js';

interface OpenAIMessage {
  role: string;
  content: string;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: {
      name: string;
      arguments: string;
    };
  }>;
}

interface OpenAIToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

interface OpenAIChatPayload {
  model: string;
  messages: OpenAIMessage[];
  tools?: OpenAIToolDefinition[];
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
  stop?: string[];
  response_format?: { type: 'json_object' };
  stream: boolean;
}

interface OpenAIChatResponse {
  error?: { message?: string };
  choices: Array<{
    finish_reason: string | null;
    message: {
      content?: string | null;
      tool_calls?: Array<{
        id: string;
        function: {
          name: string;
          arguments: string | Record<string, unknown>;
        };
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

interface OpenAIStreamChunk {
  choices: Array<{
    delta?: {
      content?: string;
      tool_calls?: Array<{
        id?: string;
        index?: number;
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

function parseToolArguments(raw: string | Record<string, unknown> | undefined): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return raw;
}

export abstract class BaseOpenAICompatibleProvider implements LLMProvider {
  abstract id: string;
  abstract name: string;
  protected baseUrl: string;
  protected apiKey: string;

  constructor(baseUrl: string, apiKey: string) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.apiKey = apiKey;
  }

  abstract initialize(): Promise<void>;
  abstract isAvailable(): Promise<boolean>;
  abstract listModels(): Promise<ModelInfo[]>;
  abstract getCapabilities(model: string): ModelCapabilities;

  protected getHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.apiKey}`,
    };
  }

  protected mapMessages(messages: Message[]): OpenAIMessage[] {
    return messages.map((msg) => {
      const openAiMsg: OpenAIMessage = { role: msg.role, content: msg.content };
      if (msg.role === 'tool' && msg.toolCallId) {
        openAiMsg.tool_call_id = msg.toolCallId;
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        openAiMsg.tool_calls = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments:
              typeof tc.arguments === 'string'
                ? tc.arguments
                : JSON.stringify(tc.arguments || {}),
          },
        }));
      }
      return openAiMsg;
    });
  }

  protected mapTools(tools: ToolDefinition[] | undefined): OpenAIToolDefinition[] | undefined {
    if (!tools || tools.length === 0) return undefined;
    return tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }

  protected fetchWithRetry(
    url: string,
    options: RequestInit & HttpTransportOptions,
  ): Promise<Response> {
    return fetchWithRetry(url, options, this.id);
  }

  private buildChatPayload(request: GenerateRequest, stream: boolean): OpenAIChatPayload {
    const caps = this.getCapabilities(request.model);
    return {
      model: request.model,
      messages: this.mapMessages(request.messages),
      tools: caps.supportsTools ? this.mapTools(request.tools) : undefined,
      temperature: request.temperature,
      max_tokens: request.maxTokens,
      top_p: request.topP,
      stop: request.stop,
      response_format: request.responseFormat === 'json' ? { type: 'json_object' } : undefined,
      stream,
    };
  }

  private async sendChatRequest(request: GenerateRequest, stream: boolean): Promise<Response> {
    const payload = this.buildChatPayload(request, stream);
    const url = `${this.baseUrl}/chat/completions`;

    try {
      return await this.fetchWithRetry(url, {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify(payload),
        signal: request.signal,
      });
    } catch (err: unknown) {
      if (!(err instanceof ProviderError)) {
        throw err;
      }
      let retryWithCompat = false;
      if (err.message.includes('tool calling') || err.message.includes('tools')) {
        delete payload.tools;
        retryWithCompat = true;
      }
      if (err.message.includes('single user message')) {
        const combined = payload.messages
          .map((m) => `${m.role.toUpperCase()}: ${m.content || ''}`)
          .join('\n\n');
        payload.messages = [{ role: 'user', content: combined }];
        delete payload.tools;
        delete payload.response_format;
        retryWithCompat = true;
      }

      if (!retryWithCompat) {
        throw err;
      }

      return this.fetchWithRetry(url, {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify(payload),
        signal: request.signal,
      });
    }
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    const response = await this.sendChatRequest(request, false);
    const data = (await response.json()) as OpenAIChatResponse;
    if (data.error) {
      throw new ProviderError(data.error.message || JSON.stringify(data.error), this.id, false);
    }
    const choice = data.choices[0]!;

    const toolCalls: ToolCall[] = (choice.message.tool_calls || []).map((tc) => ({
      id: tc.id,
      name: tc.function.name,
      arguments: parseToolArguments(tc.function.arguments),
    }));

    return {
      content: choice.message.content || '',
      toolCalls,
      usage: {
        inputTokens: data.usage?.prompt_tokens || 0,
        outputTokens: data.usage?.completion_tokens || 0,
        totalTokens: data.usage?.total_tokens || 0,
      },
      finishReason: this.mapFinishReason(choice.finish_reason),
      model: request.model,
      provider: this.id,
    };
  }

  async *stream(request: GenerateRequest): AsyncIterable<StreamEvent> {
    const response = await this.sendChatRequest(request, true);

    if (!response.body) {
      throw new ProviderError('No response body returned for stream', this.id, false);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith('data: ')) continue;

          const dataStr = trimmed.slice(6);
          if (dataStr === '[DONE]') {
            yield { type: 'done' };
            return;
          }

          try {
            const data = JSON.parse(dataStr) as OpenAIStreamChunk;
            const delta = data.choices[0]?.delta;

            if (delta?.content) {
              yield { type: 'content', content: delta.content };
            }

            if (delta?.tool_calls) {
              for (const tc of delta.tool_calls) {
                if (tc.id) {
                  yield {
                    type: 'tool_call_start',
                    toolCall: {
                      id: tc.id,
                      index: tc.index,
                      name: tc.function?.name,
                      arguments: {},
                    },
                  };
                }
                if (tc.function?.arguments) {
                  yield {
                    type: 'tool_call_delta',
                    toolCall: {
                      id: tc.id,
                      index: tc.index,
                      name: tc.function?.name || undefined,
                      arguments: tc.function.arguments,
                    },
                  };
                }
              }
            }

            if (data.usage) {
              yield {
                type: 'usage',
                usage: {
                  inputTokens: data.usage.prompt_tokens ?? 0,
                  outputTokens: data.usage.completion_tokens ?? 0,
                  totalTokens: data.usage.total_tokens ?? 0,
                },
              };
            }
          } catch (e: unknown) {
            console.warn(`Failed to parse SSE event data: ${dataStr}`, e);
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  protected mapFinishReason(reason: string | null): GenerateResponse['finishReason'] {
    switch (reason) {
      case 'stop':
        return 'stop';
      case 'tool_calls':
        return 'tool_calls';
      case 'length':
        return 'length';
      default:
        return 'unknown';
    }
  }
}
