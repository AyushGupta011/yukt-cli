import { BaseOpenAICompatibleProvider } from './base-openai-compatible.js';
import { ModelCapabilities } from '../types.js';

export class NvidiaProvider extends BaseOpenAICompatibleProvider {
  id = 'nvidia';
  name = 'NVIDIA';

  constructor(apiKey: string) {
    super('https://integrate.api.nvidia.com/v1', apiKey);
  }

  async initialize(): Promise<void> {}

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
    return data.data.map((m: any) => ({
      id: m.id,
      name: m.id,
      provider: this.id,
      capabilities: this.getCapabilities(m.id),
      costTier: 'medium'
    }));
  }

  getCapabilities(model: string): ModelCapabilities {
    return {
      supportsTools: true,
      supportsStreaming: true,
      supportsVision: model.toLowerCase().includes('vision'),
      supportsReasoning: false,
      supportsJsonMode: true,
      maxContextWindow: 32768
    };
  }
}
