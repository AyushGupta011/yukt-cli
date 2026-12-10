import { 
  GenerateRequest, GenerateResponse, StreamEvent, 
  LLMProvider, ModelCapabilities 
} from '../types.js';

export class MockProvider implements LLMProvider {
  id = 'mock';
  name = 'Mock Provider';
  
  public responses: { content?: string, toolCalls?: any[] }[] = [];
  private callCount = 0;

  constructor(responses: { content?: string, toolCalls?: any[] }[] = []) {
    this.responses = responses;
  }

  async initialize(): Promise<void> {}
  async isAvailable(): Promise<boolean> { return true; }
  
  async listModels(): Promise<any[]> {
    return [{
      id: 'mock-model',
      name: 'Mock Model',
      provider: this.id,
      capabilities: this.getCapabilities('mock-model'),
      costTier: 'free'
    }];
  }

  getCapabilities(_model: string): ModelCapabilities {
    return {
      supportsTools: true,
      supportsStreaming: true,
      supportsVision: true,
      supportsReasoning: true,
      supportsJsonMode: true,
      maxContextWindow: 8192
    };
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    const responseTemplate = this.responses[this.callCount % Math.max(1, this.responses.length)] || { content: 'Mock response' };
    this.callCount++;
    
    return {
      content: responseTemplate.content || '',
      toolCalls: responseTemplate.toolCalls || [],
      usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
      finishReason: responseTemplate.toolCalls?.length ? 'tool_calls' : 'stop',
      model: request.model,
      provider: this.id
    };
  }

  async *stream(_request: GenerateRequest): AsyncIterable<StreamEvent> {
    const responseTemplate = this.responses[this.callCount % Math.max(1, this.responses.length)] || { content: 'Mock response stream' };
    this.callCount++;

    if (responseTemplate.content) {
      const words = responseTemplate.content.split(' ');
      for (const word of words) {
        yield { type: 'content', content: word + ' ' };
        await new Promise(r => setTimeout(r, 10)); // tiny delay
      }
    }
    
    if (responseTemplate.toolCalls) {
      for (let i = 0; i < responseTemplate.toolCalls.length; i++) {
        const tc = responseTemplate.toolCalls[i];
        yield {
          type: 'tool_call_start',
          toolCall: { id: tc.id, name: tc.name, arguments: {} }
        };
        yield {
          type: 'tool_call_delta',
          toolCall: { name: tc.name, arguments: tc.arguments as any }
        };
      }
    }

    yield { type: 'done' };
  }
}
