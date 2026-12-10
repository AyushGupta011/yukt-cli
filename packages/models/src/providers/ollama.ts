import { ModelInfo } from '@yukt/shared';
import { BaseOpenAICompatibleProvider } from './base-openai-compatible.js';
import { ModelCapabilities } from '../types.js';

export class OllamaProvider extends BaseOpenAICompatibleProvider {
  id = 'ollama';
  name = 'Ollama';

  constructor(baseUrl: string = 'http://localhost:11434/v1') {
    // Ollama supports an OpenAI-compatible endpoint at /v1
    super(baseUrl, 'ollama-local');
  }

  async initialize(): Promise<void> {}

  async isAvailable(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl.replace('/v1', '')}/api/tags`);
      return res.ok;
    } catch {
      return false;
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    // Using native Ollama endpoint for model discovery since it's richer
    const res = await fetch(`${this.baseUrl.replace('/v1', '')}/api/tags`);
    if (!res.ok) throw new Error('Failed to fetch Ollama models');
    const data = (await res.json()) as { models?: Array<{ name: string }> };
    const entries = Array.isArray(data.models) ? data.models : [];

    return entries.map((m) => {
      const caps = this.getCapabilities(m.name);
      return {
        id: m.name,
        name: m.name,
        provider: this.id,
        contextWindow: caps.maxContextWindow,
        supportsTools: caps.supportsTools,
        supportsStreaming: caps.supportsStreaming,
        supportsVision: caps.supportsVision,
        supportsReasoning: caps.supportsReasoning,
        costTier: 'local',
      };
    });
  }

  getCapabilities(model: string): ModelCapabilities {
    return {
      supportsTools: true, // Newer ollama supports tools
      supportsStreaming: true,
      supportsVision: model.includes('llava') || model.includes('vision'),
      supportsReasoning: false,
      supportsJsonMode: true,
      maxContextWindow: 8192
    };
  }
}
