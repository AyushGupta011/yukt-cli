import { BaseOpenAICompatibleProvider } from './base-openai-compatible.js';
import { ModelCapabilities } from '../types.js';

export class OpenAIProvider extends BaseOpenAICompatibleProvider {
  id = 'openai';
  name = 'OpenAI';

  constructor(apiKey: string) {
    super('https://api.openai.com/v1', apiKey);
  }

  async initialize(): Promise<void> {
    // No specific init required
  }

  async isAvailable(): Promise<boolean> {
    try {
      const res = await this.fetchWithRetry(`${this.baseUrl}/models`, {
        headers: this.getHeaders()
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async listModels(): Promise<any[]> {
    const res = await this.fetchWithRetry(`${this.baseUrl}/models`, {
      headers: this.getHeaders()
    });
    const data = await res.json() as any;
    
    return data.data
      .filter((m: any) => m.id.startsWith('gpt-') || m.id.startsWith('o1') || m.id.startsWith('o3'))
      .map((m: any) => ({
        id: m.id,
        name: m.id,
        provider: this.id,
        ...this.getCapabilities(m.id),
        costTier: m.id.includes('mini') ? 'low' : 'high'
      }));
  }

  getCapabilities(model: string): ModelCapabilities {
    const isOModel = model.startsWith('o1') || model.startsWith('o3');
    return {
      supportsTools: !isOModel || model.includes('mini'), // Just heuristics for now
      supportsStreaming: true,
      supportsVision: model.includes('vision') || model === 'gpt-4o' || model === 'gpt-4o-mini',
      supportsReasoning: isOModel,
      supportsJsonMode: !isOModel,
      maxContextWindow: model.includes('gpt-4') || model.startsWith('o') ? 128000 : 16384
    };
  }
}
