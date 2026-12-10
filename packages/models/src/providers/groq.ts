import { ModelInfo } from '@yukt/shared';
import { BaseOpenAICompatibleProvider } from './base-openai-compatible.js';
import { ModelCapabilities } from '../types.js';

export class GroqProvider extends BaseOpenAICompatibleProvider {
  id = 'groq';
  name = 'Groq';

  constructor(apiKey: string) {
    super('https://api.groq.com/openai/v1', apiKey);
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

  // Patterns for models that are NOT general-purpose chat models
  private static NON_CHAT_PATTERNS = [
    'guard',       // llama-guard, llama-prompt-guard — moderation/classification
    'safeguard',   // gpt-oss-safeguard — safety model
    'whisper',     // whisper — speech-to-text
    'distil',      // distil-whisper — speech-to-text
    'orpheus',     // orpheus — text-to-speech
    'playai',      // playai — text-to-speech
  ];

  private isChatModel(modelId: string): boolean {
    const lower = modelId.toLowerCase();
    return !GroqProvider.NON_CHAT_PATTERNS.some(pattern => lower.includes(pattern));
  }

  async listModels(): Promise<ModelInfo[]> {
    const res = await this.fetchWithRetry(`${this.baseUrl}/models`, {
      headers: this.getHeaders()
    });
    const data = (await res.json()) as { data?: Array<{ id: string }> };
    const entries = Array.isArray(data.data) ? data.data : [];
    return entries
      .filter((m) => this.isChatModel(m.id))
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
          costTier: 'free',
        };
      });
  }

  getCapabilities(model: string): ModelCapabilities {
    const lower = model.toLowerCase();

    // Most modern chat models on Groq support tools via the OpenAI-compatible API
    const supportsTools = !GroqProvider.NON_CHAT_PATTERNS.some(p => lower.includes(p));

    return {
      supportsTools,
      supportsStreaming: true,
      supportsVision: lower.includes('vision'),
      supportsReasoning: lower.includes('deepseek') || lower.includes('qwq'),
      supportsJsonMode: true,
      maxContextWindow: lower.includes('120b') ? 131072 :
                         lower.includes('compound') ? 131072 :
                         lower.includes('qwen') ? 131072 : 8192
    };
  }
}

