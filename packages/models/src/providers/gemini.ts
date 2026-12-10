import {
  GenerateRequest, GenerateResponse, StreamEvent,
  LLMProvider, ModelCapabilities, ProviderError, CancellationError
} from '../types.js';
import { Message, ToolCall } from '@yukt/shared';

export class GeminiProvider implements LLMProvider {
  id = 'gemini';
  name = 'Google Gemini';
  private baseUrl = 'https://generativelanguage.googleapis.com/v1beta';

  constructor(private apiKey: string) { }

  async initialize(): Promise<void> { }

  async isAvailable(): Promise<boolean> {
    return !!this.apiKey;
  }

  async listModels(): Promise<any[]> {
    return [
      { id: 'gemini-3.1-pro', costTier: 'medium' },
      { id: 'gemini-3.5-flash', costTier: 'low' },
      { id: 'gemini-3.6-flash', costTier: 'medium' },
      { id: 'gemini-3.7-flash', costTier: 'low' }
    ].map(m => ({
      id: m.id,
      name: m.id,
      provider: this.id,
      capabilities: this.getCapabilities(m.id),
      costTier: m.costTier
    }));
  }

  getCapabilities(model: string): ModelCapabilities {
    return {
      supportsTools: true,
      supportsStreaming: true,
      supportsVision: true,
      supportsReasoning: false,
      supportsJsonMode: true,
      maxContextWindow: model.includes('pro') ? 2000000 : 1000000
    };
  }

  private mapMessages(messages: Message[]): any[] {
    const contents: any[] = [];

    for (const msg of messages) {
      if (msg.role === 'system') {
        // Gemini has a systemInstruction field at the root, but for simple mapping we can prepend or use role 'user'
        // For accurate mapping, system instruction should be handled separately, but we'll merge here for simplicity if needed.
        contents.push({ role: 'user', parts: [{ text: `System Instruction:\n${msg.content}` }] });
      } else if (msg.role === 'tool') {
        contents.push({
          role: 'function',
          parts: [{
            functionResponse: {
              name: msg.toolCallId || 'unknown',
              response: { result: msg.content }
            }
          }]
        });
      } else if (msg.role === 'assistant') {
        const parts: any[] = [];
        if (msg.content) parts.push({ text: msg.content });
        if (msg.toolCalls) {
          msg.toolCalls.forEach(tc => {
            parts.push({
              functionCall: {
                name: tc.name,
                args: JSON.parse((tc.arguments as unknown as string) || '{}')
              }
            });
          });
        }
        contents.push({ role: 'model', parts });
      } else {
        contents.push({ role: 'user', parts: [{ text: msg.content }] });
      }
    }
    return contents;
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    const url = `${this.baseUrl}/models/${request.model}:generateContent?key=${this.apiKey}`;

    const payload: any = {
      contents: this.mapMessages(request.messages),
      generationConfig: {
        temperature: request.temperature,
        maxOutputTokens: request.maxTokens,
        stopSequences: request.stop
      }
    };

    if (request.tools && request.tools.length > 0) {
      payload.tools = [{
        functionDeclarations: request.tools.map(t => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters
        }))
      }];
    }

    const res = await this.fetchWithRetry(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: request.signal
    });

    const data = await res.json() as any;
    const candidate = data.candidates?.[0];

    let content = '';
    const toolCalls: ToolCall[] = [];

    if (candidate?.content?.parts) {
      for (const part of candidate.content.parts) {
        if (part.text) content += part.text;
        if (part.functionCall) {
          toolCalls.push({
            id: Math.random().toString(36).substring(7), // Gemini doesn't return IDs natively
            name: part.functionCall.name,
            arguments: part.functionCall.args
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
        totalTokens: data.usageMetadata?.totalTokenCount || 0
      },
      finishReason: candidate?.finishReason === 'STOP' ? 'stop' : 'unknown',
      model: request.model,
      provider: this.id
    };
  }

  async *stream(request: GenerateRequest): AsyncIterable<StreamEvent> {
    const url = `${this.baseUrl}/models/${request.model}:streamGenerateContent?alt=sse&key=${this.apiKey}`;

    const payload: any = {
      contents: this.mapMessages(request.messages),
      generationConfig: {
        temperature: request.temperature,
        maxOutputTokens: request.maxTokens,
        stopSequences: request.stop
      }
    };

    if (request.tools && request.tools.length > 0) {
      payload.tools = [{
        functionDeclarations: request.tools.map(t => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters
        }))
      }];
    }

    const res = await this.fetchWithRetry(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: request.signal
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
          if (!line.startsWith('data: ')) continue;
          const dataStr = line.slice(6).trim();
          if (!dataStr) continue;

          try {
            const data = JSON.parse(dataStr);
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
                      id: Math.random().toString(36).substring(7),
                      name: part.functionCall.name,
                      arguments: part.functionCall.args
                    }
                  };
                }
              }
            }
          } catch (e) {
            // Ignore parse errors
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
        throw new ProviderError(`HTTP ${response.status}: ${text}`, this.id, response.status === 429 || response.status >= 500);
      }
      return response;
    } catch (error) {
      if ((error as any).name === 'AbortError') throw new CancellationError();
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(`Network error: ${error}`, this.id, true);
    }
  }
}
