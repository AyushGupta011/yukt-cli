import { 
  GenerateRequest, GenerateResponse, StreamEvent, 
  LLMProvider, ModelCapabilities, ProviderError, CancellationError 
} from '../types.js';
import { Message } from '@yukt/shared';

export class AnthropicProvider implements LLMProvider {
  id = 'anthropic';
  name = 'Anthropic';
  private baseUrl = 'https://api.anthropic.com/v1';

  constructor(private apiKey: string) {}

  async initialize(): Promise<void> {}

  async isAvailable(): Promise<boolean> {
    return !!this.apiKey;
  }

  async listModels(): Promise<any[]> {
    return [
      'claude-3-5-sonnet-20241022',
      'claude-3-5-haiku-20241022',
      'claude-3-opus-20240229'
    ].map(id => ({
      id,
      name: id,
      provider: this.id,
      ...this.getCapabilities(id),
      costTier: id.includes('haiku') ? 'low' : 'high'
    }));
  }

  getCapabilities(_model: string): ModelCapabilities {
    return {
      supportsTools: true,
      supportsStreaming: true,
      supportsVision: true,
      supportsReasoning: false,
      supportsJsonMode: false, // Anthropic prefers instructions
      maxContextWindow: 200000
    };
  }

  private mapMessages(messages: Message[]): { system: string, messages: any[] } {
    let system = '';
    const anthropicMessages: any[] = [];
    
    for (const msg of messages) {
      if (msg.role === 'system') {
        system += msg.content + '\n';
      } else if (msg.role === 'tool') {
        anthropicMessages.push({
          role: 'user',
          content: [{
            type: 'tool_result',
            tool_use_id: msg.toolCallId,
            content: msg.content
          }]
        });
      } else if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
        const content: any[] = [];
        if (msg.content) content.push({ type: 'text', text: msg.content });
        msg.toolCalls.forEach(tc => {
          content.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.name,
            input: tc.arguments
          });
        });
        anthropicMessages.push({ role: 'assistant', content });
      } else {
        anthropicMessages.push({ role: msg.role, content: msg.content });
      }
    }
    
    return { system, messages: anthropicMessages };
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    const { system, messages } = this.mapMessages(request.messages);
    
    const payload: any = {
      model: request.model,
      system: system || undefined,
      messages,
      max_tokens: request.maxTokens || 4096,
      temperature: request.temperature,
      tools: request.tools?.map(t => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters
      }))
    };

    const res = await this.fetchWithRetry(`${this.baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: request.signal
    });

    const data = await res.json() as any;
    
    let content = '';
    const toolCalls: any[] = [];
    
    for (const block of data.content) {
      if (block.type === 'text') {
        content += block.text;
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id,
          name: block.name,
          arguments: block.input
        });
      }
    }

    return {
      content,
      toolCalls,
      usage: {
        inputTokens: data.usage.input_tokens,
        outputTokens: data.usage.output_tokens,
        totalTokens: data.usage.input_tokens + data.usage.output_tokens
      },
      finishReason: data.stop_reason === 'tool_use' ? 'tool_calls' : data.stop_reason === 'max_tokens' ? 'length' : 'stop',
      model: request.model,
      provider: this.id
    };
  }

  async *stream(request: GenerateRequest): AsyncIterable<StreamEvent> {
    const { system, messages } = this.mapMessages(request.messages);
    
    const payload: any = {
      model: request.model,
      system: system || undefined,
      messages,
      max_tokens: request.maxTokens || 4096,
      temperature: request.temperature,
      stream: true,
      tools: request.tools?.map(t => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters
      }))
    };

    const res = await this.fetchWithRetry(`${this.baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: request.signal
    });

    if (!res.body) throw new ProviderError('No response body', this.id, false);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    
    let currentToolCallId = '';
    let currentToolName = '';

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
            const event = JSON.parse(dataStr);
            
            switch (event.type) {
              case 'message_start':
                yield {
                  type: 'usage',
                  usage: { inputTokens: event.message.usage.input_tokens, outputTokens: 0, totalTokens: event.message.usage.input_tokens }
                };
                break;
              case 'content_block_start':
                if (event.content_block.type === 'tool_use') {
                  currentToolCallId = event.content_block.id;
                  currentToolName = event.content_block.name;
                  yield {
                    type: 'tool_call_start',
                    toolCall: {
                      id: currentToolCallId,
                      index: event.index,
                      name: currentToolName,
                      arguments: {}
                    }
                  };
                }
                break;
              case 'content_block_delta':
                if (event.delta.type === 'text_delta') {
                  yield { type: 'content', content: event.delta.text };
                } else if (event.delta.type === 'input_json_delta') {
                  yield {
                    type: 'tool_call_delta',
                    toolCall: {
                      id: currentToolCallId,
                      index: event.index,
                      name: currentToolName,
                      arguments: event.delta.partial_json as string
                    }
                  };
                }
                break;
              case 'message_delta':
                if (event.usage) {
                  yield {
                    type: 'usage',
                    usage: { inputTokens: 0, outputTokens: event.usage.output_tokens, totalTokens: event.usage.output_tokens }
                  };
                }
                break;
              case 'message_stop':
                yield { type: 'done' };
                break;
            }
          } catch (e) {
            // Ignore parse errors on incomplete JSON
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
