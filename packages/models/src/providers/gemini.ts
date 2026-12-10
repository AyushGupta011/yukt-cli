import { randomUUID } from 'crypto';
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

interface GeminiPart {
  text?: string;
  functionCall?: {
    name: string;
    args: Record<string, unknown>;
  };
  functionResponse?: {
    name: string;
    response: { result: string };
  };
}

interface GeminiContent {
  role: 'user' | 'model' | 'function';
  parts: GeminiPart[];
}

function normalizeArgsObject(args: unknown): Record<string, unknown> {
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

export class GeminiProvider implements LLMProvider {
  id = 'gemini';
  name = 'Google Gemini';
  private baseUrl: string;

  constructor(
    private apiKey: string,
    baseUrl = 'https://generativelanguage.googleapis.com/v1beta',
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  async initialize(): Promise<void> {}

  async isAvailable(): Promise<boolean> {
    return !!this.apiKey;
  }

  async listModels(): Promise<ModelInfo[]> {
    const models: Array<{ id: string; costTier: ModelInfo['costTier'] }> = [
      { id: 'gemini-3.1-pro', costTier: 'medium' },
      { id: 'gemini-3.5-flash', costTier: 'low' },
      { id: 'gemini-3.6-flash', costTier: 'medium' },
      { id: 'gemini-3.7-flash', costTier: 'low' },
    ];
    return models.map((m) => {
      const caps = this.getCapabilities(m.id);
      return {
        id: m.id,
        name: m.id,
        provider: this.id,
        contextWindow: caps.maxContextWindow,
        supportsTools: caps.supportsTools,
        supportsStreaming: caps.supportsStreaming,
        supportsVision: caps.supportsVision,
        supportsReasoning: caps.supportsReasoning,
        costTier: m.costTier,
      };
    });
  }

  getCapabilities(model: string): ModelCapabilities {
    return {
      supportsTools: true,
      supportsStreaming: true,
      supportsVision: true,
      supportsReasoning: false,
      supportsJsonMode: true,
      maxContextWindow: model.includes('pro') ? 2000000 : 1000000,
    };
  }

  private getHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'x-goog-api-key': this.apiKey,
    };
  }

  private mapMessages(messages: Message[]): {
    systemInstruction?: { parts: Array<{ text: string }> };
    contents: GeminiContent[];
  } {
    const systemParts: string[] = [];
    const contents: GeminiContent[] = [];
    const callIdToName = new Map<string, string>();

    for (const msg of messages) {
      if (msg.role === 'system') {
        if (msg.content) {
          systemParts.push(msg.content);
        }
        continue;
      }

      if (msg.role === 'tool') {
        const fnName = (msg.toolCallId && callIdToName.get(msg.toolCallId)) || msg.toolCallId || 'unknown';
        const part: GeminiPart = {
          functionResponse: {
            name: fnName,
            response: { result: msg.content },
          },
        };
        const prev = contents[contents.length - 1];
        if (prev && prev.role === 'function') {
          prev.parts.push(part);
        } else {
          contents.push({
            role: 'function',
            parts: [part],
          });
        }
        continue;
      }

      if (msg.role === 'assistant') {
        const parts: GeminiPart[] = [];
        if (msg.content) {
          parts.push({ text: msg.content });
        }
        if (msg.toolCalls && msg.toolCalls.length > 0) {
          for (const tc of msg.toolCalls) {
            if (tc.id && tc.name) {
              callIdToName.set(tc.id, tc.name);
            }
            parts.push({
              functionCall: {
                name: tc.name,
                args: normalizeArgsObject(tc.arguments),
              },
            });
          }
        }
        contents.push({ role: 'model', parts });
        continue;
      }

      contents.push({ role: 'user', parts: [{ text: msg.content }] });
    }

    return {
      systemInstruction:
        systemParts.length > 0 ? { parts: [{ text: systemParts.join('\n') }] } : undefined,
      contents,
    };
  }

  private buildPayload(request: GenerateRequest): Record<string, unknown> {
    const { systemInstruction, contents } = this.mapMessages(request.messages);
    const payload: Record<string, unknown> = {
      contents,
      generationConfig: {
        temperature: request.temperature,
        maxOutputTokens: request.maxTokens,
        stopSequences: request.stop,
      },
    };
    if (systemInstruction) {
      payload.systemInstruction = systemInstruction;
    }
    if (request.tools && request.tools.length > 0) {
      payload.tools = [
        {
          functionDeclarations: request.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ];
    }
    return payload;
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    const url = `${this.baseUrl}/models/${request.model}:generateContent`;
    const payload = this.buildPayload(request);

    const res = await this.fetchWithRetry(url, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(payload),
      signal: request.signal,
    });

    const data = (await res.json()) as {
      candidates?: Array<{
        finishReason?: string;
        content?: { parts?: Array<{ text?: string; functionCall?: { name: string; args?: Record<string, unknown> } }> };
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        totalTokenCount?: number;
      };
    };
    const candidate = data.candidates?.[0];

    let content = '';
    const toolCalls: ToolCall[] = [];

    if (candidate?.content?.parts) {
      for (const part of candidate.content.parts) {
        if (part.text) content += part.text;
        if (part.functionCall) {
          toolCalls.push({
            id: randomUUID(),
            name: part.functionCall.name,
            arguments: normalizeArgsObject(part.functionCall.args),
          });
        }
      }
    }

    return {
      content,
      toolCalls,
      usage: {
        inputTokens: data.usageMetadata?.promptTokenCount || 0,
        outputTokens: data.usageMetadata?.candidatesTokenCount || 0,
        totalTokens: data.usageMetadata?.totalTokenCount || 0,
      },
      finishReason:
        toolCalls.length > 0
          ? 'tool_calls'
          : candidate?.finishReason === 'STOP'
            ? 'stop'
            : 'unknown',
      model: request.model,
      provider: this.id,
    };
  }

  async *stream(request: GenerateRequest): AsyncIterable<StreamEvent> {
    const url = `${this.baseUrl}/models/${request.model}:streamGenerateContent?alt=sse`;
    const payload = this.buildPayload(request);

    const res = await this.fetchWithRetry(url, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(payload),
      signal: request.signal,
    });

    if (!res.body) throw new ProviderError('No body', this.id);

    const reader = res.body.getReader();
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
          if (!trimmed.startsWith('data: ')) continue;
          const dataStr = trimmed.slice(6).trim();
          if (!dataStr) continue;

          try {
            const data = JSON.parse(dataStr) as {
              candidates?: Array<{
                content?: {
                  parts?: Array<{
                    text?: string;
                    functionCall?: { name: string; args?: Record<string, unknown> };
                  }>;
                };
              }>;
              usageMetadata?: {
                promptTokenCount?: number;
                candidatesTokenCount?: number;
                totalTokenCount?: number;
              };
            };
            const candidate = data.candidates?.[0];

            if (candidate?.content?.parts) {
              for (const part of candidate.content.parts) {
                if (part.text) {
                  yield { type: 'content', content: part.text };
                }
                if (part.functionCall) {
                  yield {
                    type: 'tool_call_start',
                    toolCall: {
                      id: randomUUID(),
                      name: part.functionCall.name,
                      arguments: normalizeArgsObject(part.functionCall.args),
                    },
                  };
                }
              }
            }

            if (data.usageMetadata) {
              const inputTokens = data.usageMetadata.promptTokenCount || 0;
              const outputTokens = data.usageMetadata.candidatesTokenCount || 0;
              yield {
                type: 'usage',
                usage: {
                  inputTokens,
                  outputTokens,
                  totalTokens: data.usageMetadata.totalTokenCount || inputTokens + outputTokens,
                },
              };
            }
          } catch {
            // Ignore incomplete SSE chunks
          }
        }
      }
      yield { type: 'done' };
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
