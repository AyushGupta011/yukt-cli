import { Message, ToolCall } from '@yukt/shared';
import { 
  GenerateRequest, GenerateResponse, StreamEvent, 
  LLMProvider, ProviderError, CancellationError 
} from '../types.js';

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
  abstract listModels(): Promise<any[]>;
  abstract getCapabilities(model: string): any;

  protected getHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${this.apiKey}`
    };
  }

  protected mapMessages(messages: Message[]): any[] {
    return messages.map(msg => {
      const openAiMsg: any = { role: msg.role, content: msg.content };
      if (msg.role === 'tool' && msg.toolCallId) {
        openAiMsg.tool_call_id = msg.toolCallId;
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        openAiMsg.tool_calls = msg.toolCalls.map(tc => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments || {})
          }
        }));
      }
      return openAiMsg;
    });
  }

  protected mapTools(tools: any[] | undefined): any[] | undefined {
    if (!tools || tools.length === 0) return undefined;
    return tools.map(t => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters
      }
    }));
  }

  protected async fetchWithRetry(url: string, options: RequestInit): Promise<Response> {
    try {
      const response = await fetch(url, options);
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        const retryable = response.status === 429 || response.status >= 500;
        throw new ProviderError(`HTTP ${response.status}: ${text}`, this.id, retryable);
      }
      return response;
    } catch (error) {
      if ((error as any).name === 'AbortError') {
        throw new CancellationError();
      }
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(`Network error: ${error}`, this.id, true);
    }
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    const caps = this.getCapabilities(request.model);
    const payload = {
      model: request.model,
      messages: this.mapMessages(request.messages),
      tools: caps.supportsTools ? this.mapTools(request.tools) : undefined,
      temperature: request.temperature,
      max_tokens: request.maxTokens,
      top_p: request.topP,
      stop: request.stop,
      response_format: request.responseFormat === 'json' ? { type: 'json_object' } : undefined,
      stream: false
    };

    let response: Response;
    try {
      response = await this.fetchWithRetry(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify(payload),
        signal: request.signal
      });
    } catch (err: any) {
      if (err instanceof ProviderError) {
        let retry = false;
        if (err.message.includes('tool calling') || err.message.includes('tools')) {
          delete payload.tools;
          retry = true;
        }
        if (err.message.includes('single user message')) {
          // Collapse all messages into a single user message
          const combined = payload.messages.map((m: any) => `${m.role.toUpperCase()}: ${m.content || ''}`).join('\n\n');
          payload.messages = [{ role: 'user', content: combined }];
          delete (payload as any).tools;
          delete (payload as any).response_format;
          retry = true;
        }
        
        if (retry) {
          response = await this.fetchWithRetry(`${this.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: this.getHeaders(),
            body: JSON.stringify(payload),
            signal: request.signal
          });
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }

    const data = await response.json() as any;
    if (data.error) {
      throw new ProviderError(data.error.message || JSON.stringify(data.error), this.id, false);
    }
    const choice = data.choices[0];

    const toolCalls: ToolCall[] = (choice.message.tool_calls || []).map((tc: any) => ({
      id: tc.id,
      name: tc.function.name,
      arguments: tc.function.arguments
    }));

    return {
      content: choice.message.content || '',
      toolCalls,
      usage: {
        inputTokens: data.usage?.prompt_tokens || 0,
        outputTokens: data.usage?.completion_tokens || 0,
        totalTokens: data.usage?.total_tokens || 0
      },
      finishReason: this.mapFinishReason(choice.finish_reason),
      model: request.model,
      provider: this.id
    };
  }

  async *stream(request: GenerateRequest): AsyncIterable<StreamEvent> {
    const caps = this.getCapabilities(request.model);
    const payload = {
      model: request.model,
      messages: this.mapMessages(request.messages),
      tools: caps.supportsTools ? this.mapTools(request.tools) : undefined,
      temperature: request.temperature,
      max_tokens: request.maxTokens,
      top_p: request.topP,
      stop: request.stop,
      response_format: request.responseFormat === 'json' ? { type: 'json_object' } : undefined,
      stream: true
    };

    let response: Response;
    try {
      response = await this.fetchWithRetry(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify(payload),
        signal: request.signal
      });
    } catch (err: any) {
      if (err instanceof ProviderError) {
        let retry = false;
        if (err.message.includes('tool calling') || err.message.includes('tools')) {
          delete payload.tools;
          retry = true;
        }
        if (err.message.includes('single user message')) {
          // Collapse all messages into a single user message
          const combined = payload.messages.map((m: any) => `${m.role.toUpperCase()}: ${m.content || ''}`).join('\n\n');
          payload.messages = [{ role: 'user', content: combined }];
          delete (payload as any).tools;
          delete (payload as any).response_format;
          retry = true;
        }
        
        if (retry) {
          response = await this.fetchWithRetry(`${this.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: this.getHeaders(),
            body: JSON.stringify(payload),
            signal: request.signal
          });
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }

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
        buffer = lines.pop() || ''; // Keep the last incomplete line in buffer

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith('data: ')) continue;
          
          const dataStr = trimmed.slice(6);
          if (dataStr === '[DONE]') {
            yield { type: 'done' };
            return;
          }

          try {
            const data = JSON.parse(dataStr);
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
                      arguments: {}
                    }
                  };
                }
                if (tc.function?.arguments) {
                  yield {
                    type: 'tool_call_delta',
                    toolCall: {
                      id: tc.id,
                      index: tc.index,
                      name: tc.function?.name || undefined,
                      arguments: tc.function.arguments as string
                    }
                  };
                }
              }
            }

            if (data.usage) {
              yield {
                type: 'usage',
                usage: {
                  inputTokens: data.usage.prompt_tokens,
                  outputTokens: data.usage.completion_tokens,
                  totalTokens: data.usage.total_tokens
                }
              };
            }
          } catch (e) {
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
      case 'stop': return 'stop';
      case 'tool_calls': return 'tool_calls';
      case 'length': return 'length';
      default: return 'unknown';
    }
  }
}
