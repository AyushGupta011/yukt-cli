import type { CostTier } from '@yukt/shared';
import type { ModelPricingEntry } from './schema.js';

/**
 * Default USD pricing per 1M tokens for well-known cloud models.
 * Unknown models are NOT guessed as $0 unless explicitly local/free or listed in config.pricing.
 */
export const DEFAULT_MODEL_PRICING: Record<string, ModelPricingEntry> = {
  // OpenAI
  'gpt-4o': { inputPer1M: 2.5, outputPer1M: 10.0 },
  'gpt-4o-mini': { inputPer1M: 0.15, outputPer1M: 0.6 },
  'gpt-4.1': { inputPer1M: 2.0, outputPer1M: 8.0 },
  'gpt-4.1-mini': { inputPer1M: 0.4, outputPer1M: 1.6 },
  'o1': { inputPer1M: 15.0, outputPer1M: 60.0 },
  'o3': { inputPer1M: 10.0, outputPer1M: 40.0 },
  'o3-mini': { inputPer1M: 1.1, outputPer1M: 4.4 },

  // Anthropic
  'claude-3-5-sonnet-20241022': { inputPer1M: 3.0, outputPer1M: 15.0 },
  'claude-3-5-haiku-20241022': { inputPer1M: 0.8, outputPer1M: 4.0 },
  'claude-3-opus-20240229': { inputPer1M: 15.0, outputPer1M: 75.0 },
  'claude-3-7-sonnet-20250219': { inputPer1M: 3.0, outputPer1M: 15.0 },

  // Google Gemini
  'gemini-3.1-pro': { inputPer1M: 1.25, outputPer1M: 10.0 },
  'gemini-3.5-flash': { inputPer1M: 0.15, outputPer1M: 0.6 },
  'gemini-3.6-flash': { inputPer1M: 0.3, outputPer1M: 2.5 },
  'gemini-3.7-flash': { inputPer1M: 0.15, outputPer1M: 0.6 },
  'gemini-2.5-pro': { inputPer1M: 1.25, outputPer1M: 10.0 },
  'gemini-2.5-flash': { inputPer1M: 0.15, outputPer1M: 0.6 },
  'gemini-2.0-flash': { inputPer1M: 0.1, outputPer1M: 0.4 },
};

export interface ModelCostCalculation {
  costUsd: number | null;
  known: boolean;
  rate?: ModelPricingEntry;
}

export function resolveModelPricing(params: {
  model: string;
  provider?: string;
  costTier?: CostTier;
  customPricing?: Record<string, ModelPricingEntry>;
}): ModelPricingEntry | undefined {
  const { model, provider, costTier, customPricing } = params;
  const scopedKey = provider ? `${provider}/${model}` : undefined;

  if (customPricing) {
    if (scopedKey && customPricing[scopedKey]) return customPricing[scopedKey];
    if (customPricing[model]) return customPricing[model];
  }

  if (scopedKey && DEFAULT_MODEL_PRICING[scopedKey]) {
    return DEFAULT_MODEL_PRICING[scopedKey];
  }
  if (DEFAULT_MODEL_PRICING[model]) {
    return DEFAULT_MODEL_PRICING[model];
  }

  if (provider === 'ollama' || costTier === 'local' || costTier === 'free') {
    return { inputPer1M: 0, outputPer1M: 0 };
  }

  return undefined;
}

export function calculateModelCost(params: {
  model: string;
  provider?: string;
  costTier?: CostTier;
  inputTokens: number;
  outputTokens: number;
  customPricing?: Record<string, ModelPricingEntry>;
}): ModelCostCalculation {
  const rate = resolveModelPricing(params);
  if (!rate) {
    return { costUsd: null, known: false };
  }

  const inputCost = (Math.max(0, params.inputTokens) / 1_000_000) * rate.inputPer1M;
  const outputCost = (Math.max(0, params.outputTokens) / 1_000_000) * rate.outputPer1M;
  return {
    costUsd: inputCost + outputCost,
    known: true,
    rate,
  };
}
