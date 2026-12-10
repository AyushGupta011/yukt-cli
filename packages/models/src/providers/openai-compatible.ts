import { BaseOpenAICompatibleProvider } from './base-openai-compatible.js';
import { ModelCapabilities } from '../types.js';

export class GenericOpenAIProvider extends BaseOpenAICompatibleProvider {
  id: string;
  name: string;

  constructor(id: string, name: string, baseUrl: string, apiKey: string) {
    super(baseUrl, apiKey);
    this.id = id;
    this.name = name;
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

  getCapabilities(_model: string): ModelCapabilities {
    return {
      supportsTools: true,
      supportsStreaming: true,
      supportsVision: false,
      supportsReasoning: false,
      supportsJsonMode: true,
      maxContextWindow: 8192
    };
  }
}
