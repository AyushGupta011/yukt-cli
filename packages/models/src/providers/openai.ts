import { ModelInfo } from '@yukt/shared';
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

  async listModels(): Promise<ModelInfo[]> {
    const res = await this.fetchWithRetry(`${this.baseUrl}/models`, {
      headers: this.getHeaders()
    });
    const data = (await res.json()) as { data?: Array<{ id: string }> };
    const entries = Array.isArray(data.data) ? data.data : [];

    return entries
      .filter((m) => m.id.startsWith('gpt-') || m.id.startsWith('o1') || m.id.startsWith('o3'))
      .map((m) => {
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
          costTier: m.id.includes('mini') ? 'low' : 'high',
        };
      });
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
