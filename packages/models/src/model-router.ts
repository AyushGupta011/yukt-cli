import { ModelInfo } from '@yukt/shared';
import { CostTier, LLMProvider, ModelCapabilities } from './types.js';
import { ModelRegistry } from './model-registry.js';
import { ProviderRegistry } from './provider-registry.js';

export interface RoutingContext {
  taskComplexity: 'simple' | 'moderate' | 'complex';
  requiresTools: boolean;
  requiresStreaming: boolean;
  requiresVision: boolean;
  preferredProvider?: string;
  preferredModel?: string;
  freeMode: boolean;
  maxCostTier?: CostTier;
}

const COST_RANK: Record<CostTier, number> = {
  free: 1,
  local: 1,
  low: 2,
  medium: 3,
  high: 4
};

export class ModelRouter {
  constructor(
    private modelRegistry: ModelRegistry,
    private providerRegistry: ProviderRegistry
  ) {}
  
  async route(context: RoutingContext): Promise<{ provider: LLMProvider; model: ModelInfo }> {
    const model = await this.selectModel(context);
    const provider = this.providerRegistry.get(model.provider);
    
    if (!provider) {
      throw new Error(`Selected model ${model.id} requires provider ${model.provider} which is not available`);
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
      candidates = candidates.filter(m => m.provider === preferences.preferredProvider);
    }

    // 3. Filter by Free Mode
    if (preferences.freeMode) {
      candidates = candidates.filter(m => m.costTier === 'free' || m.costTier === 'local');
    }

    // 4. Filter by Max Cost
    if (preferences.maxCostTier) {
      const maxRank = COST_RANK[preferences.maxCostTier];
      candidates = candidates.filter(m => COST_RANK[m.costTier as CostTier] <= maxRank);
    }

    // 5. Filter by Capabilities
    candidates = candidates.filter(m => {
      const caps = m as unknown as ModelCapabilities;
      if (!caps) return false;
      if (preferences.requiresTools && !caps.supportsTools) return false;
      if (preferences.requiresStreaming && !caps.supportsStreaming) return false;
      if (preferences.requiresVision && !caps.supportsVision) return false;
      return true;
    });

    if (candidates.length === 0) {
      throw new Error('No models match the requested routing context');
    }

    // 6. Sort by Task Complexity match vs Cost
    candidates.sort((a, b) => {
      // In a real scenario, map task complexity to model capabilities
      // Here, just prioritize lower cost if simple, or higher capability if complex
      if (preferences.taskComplexity === 'simple') {
        return COST_RANK[a.costTier as CostTier] - COST_RANK[b.costTier as CostTier];
      } else if (preferences.taskComplexity === 'complex') {
        // Prefer higher capability models
        return COST_RANK[b.costTier as CostTier] - COST_RANK[a.costTier as CostTier];
      }
      return 0; // moderate
    });

    return candidates[0]!;
  }
}
