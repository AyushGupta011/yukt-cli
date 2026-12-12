import { ModelInfo } from '@yukt/shared';
import {
  CancellationError,
  CostTier,
  LLMProvider,
  ModelCapabilities,
  ProviderError,
} from './types.js';
import { ModelRegistry } from './model-registry.js';
import { ProviderRegistry } from './provider-registry.js';

export interface RoutingContext {
  taskComplexity: 'simple' | 'moderate' | 'complex';
  requiresTools: boolean;
  requiresStreaming: boolean;
  requiresVision: boolean;
  preferredProvider?: string;
  preferredModel?: string;
  fallbackModels?: string[];
  fallbackProviders?: string[];
  freeMode: boolean;
  maxCostTier?: CostTier;
}

export interface FallbackAttempt {
  provider: string;
  model: string;
  reason: string;
}

export interface FallbackExecutionResult<T> {
  value: T;
  provider: LLMProvider;
  model: ModelInfo;
  fallbacks: FallbackAttempt[];
}

const COST_RANK: Record<CostTier, number> = {
  free: 1,
  local: 1,
  low: 2,
  medium: 3,
  high: 4,
  unknown: 5,
};

function matchesPreferences(model: ModelInfo, preferences: Partial<RoutingContext>): boolean {
  if (preferences.freeMode && model.costTier !== 'free' && model.costTier !== 'local') {
    return false;
  }
  if (preferences.maxCostTier) {
    const maxRank = COST_RANK[preferences.maxCostTier];
    const modelRank = COST_RANK[model.costTier as CostTier] ?? 99;
    if (modelRank > maxRank) return false;
  }
  const caps = model as unknown as ModelCapabilities;
  if (!caps) return false;
  if (preferences.requiresTools && !caps.supportsTools) return false;
  if (preferences.requiresStreaming && !caps.supportsStreaming) return false;
  if (preferences.requiresVision && !caps.supportsVision) return false;
  return true;
}

export class ModelRouter {
  constructor(
    private modelRegistry: ModelRegistry,
    private providerRegistry: ProviderRegistry,
  ) {}

  async route(context: RoutingContext): Promise<{ provider: LLMProvider; model: ModelInfo }> {
    const model = await this.selectModel(context);
    const provider = this.providerRegistry.get(model.provider);

    if (!provider) {
      throw new Error(
        `Selected model ${model.id} requires provider ${model.provider} which is not available`,
      );
    }

    return { provider, model };
  }

  async selectModel(preferences: Partial<RoutingContext>): Promise<ModelInfo> {
    let candidates = this.modelRegistry.list();

    if (candidates.length === 0) {
      throw new Error('No models available in registry');
    }

    // 1. Direct match
    if (preferences.preferredModel) {
      const specific = this.modelRegistry.get(preferences.preferredModel);
      if (specific) return specific;
    }

    // 2. Filter by provider
    if (preferences.preferredProvider) {
      candidates = candidates.filter((m) => m.provider === preferences.preferredProvider);
    }

    // 3-5. Filter by Free Mode, Max Cost, and Capabilities
    candidates = candidates.filter((m) => matchesPreferences(m, preferences));

    if (candidates.length === 0) {
      throw new Error('No models match the requested routing context');
    }

    // 6. Sort by Task Complexity match vs Cost
    candidates.sort((a, b) => {
      const rankA = COST_RANK[a.costTier as CostTier] ?? 99;
      const rankB = COST_RANK[b.costTier as CostTier] ?? 99;
      if (preferences.taskComplexity === 'simple') {
        return rankA - rankB;
      }
      if (preferences.taskComplexity === 'complex') {
        return rankB - rankA;
      }
      return 0;
    });

    return candidates[0]!;
  }

  async selectFallbackCandidates(
    preferences: Partial<RoutingContext>,
  ): Promise<Array<{ provider: LLMProvider; model: ModelInfo }>> {
    const ordered: Array<{ provider: LLMProvider; model: ModelInfo }> = [];
    const seen = new Set<string>();

    const pushCandidate = (model: ModelInfo | undefined): void => {
      if (!model) return;
      const key = `${model.provider}:${model.id}`;
      if (seen.has(key)) return;
      const provider = this.providerRegistry.get(model.provider);
      if (!provider) return;
      seen.add(key);
      ordered.push({ provider, model });
    };

    try {
      const primary = await this.selectModel(preferences);
      pushCandidate(primary);
    } catch {
      // Continue trying fallback candidates if primary preference couldn't be satisfied directly
    }

    if (preferences.fallbackModels) {
      for (const fallbackModelId of preferences.fallbackModels) {
        pushCandidate(this.modelRegistry.get(fallbackModelId));
      }
    }

    if (preferences.fallbackProviders) {
      for (const provId of preferences.fallbackProviders) {
        const models = this.modelRegistry
          .findByProvider(provId)
          .filter((m) => matchesPreferences(m, preferences));
        for (const m of models) {
          pushCandidate(m);
        }
      }
    }

    // Finally append any other compatible models from registry if explicit chain was not exclusive
    if (!preferences.fallbackModels && !preferences.fallbackProviders) {
      for (const m of this.modelRegistry.list()) {
        if (matchesPreferences(m, preferences)) {
          pushCandidate(m);
        }
      }
    }

    if (ordered.length === 0) {
      throw new Error('No models available for primary or fallback routing');
    }

    return ordered;
  }

  async executeWithFallback<T>(
    context: Partial<RoutingContext>,
    executor: (route: { provider: LLMProvider; model: ModelInfo }) => Promise<T>,
  ): Promise<FallbackExecutionResult<T>> {
    const candidates = await this.selectFallbackCandidates(context);
    const fallbacks: FallbackAttempt[] = [];

    for (const candidate of candidates) {
      try {
        const value = await executor(candidate);
        return {
          value,
          provider: candidate.provider,
          model: candidate.model,
          fallbacks,
        };
      } catch (err: unknown) {
        if (err instanceof CancellationError) {
          throw err;
        }
        const reason = err instanceof Error ? err.message : String(err);
        fallbacks.push({
          provider: candidate.provider.id,
          model: candidate.model.id,
          reason,
        });
      }
    }

    const summary = fallbacks.map((f) => `${f.provider}/${f.model}: ${f.reason}`).join('; ');
    throw new ProviderError(`All model candidates failed (${summary})`, candidates[0]!.provider.id, false);
  }
}
