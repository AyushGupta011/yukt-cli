import { ModelInfo } from '@yukt/shared';
import { ModelCapabilities } from './types.js';
import { ProviderRegistry } from './provider-registry.js';

export class ModelRegistry {
  private models: Map<string, ModelInfo> = new Map();

  register(model: ModelInfo): void {
    this.models.set(model.id, model);
  }

  get(id: string): ModelInfo | undefined {
    return this.models.get(id);
  }

  list(): ModelInfo[] {
    return Array.from(this.models.values());
  }

  findByProvider(providerId: string): ModelInfo[] {
    return this.list().filter(m => m.provider === providerId);
  }

  findByCapability(cap: Partial<ModelCapabilities>): ModelInfo[] {
    return this.list().filter((model) => {
      const modelCaps = model as unknown as Record<string, unknown>;
      for (const [key, value] of Object.entries(cap)) {
        if (modelCaps[key] !== value) {
          return false;
        }
      }
      return true;
    });
  }

  findFree(): ModelInfo[] {
    return this.list().filter(m => m.costTier === 'free' || m.costTier === 'local');
  }

  async refreshFromProviders(providers: ProviderRegistry): Promise<void> {
    const availableProviders = await providers.getAvailable();
    this.models.clear();
    
    for (const provider of availableProviders) {
      try {
        const providerModels = await provider.listModels();
        for (const m of providerModels) {
          this.register(m);
        }
      } catch (err) {
        // Skip provider if model listing fails during refresh (avoid logging raw error objects/headers)
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`Failed to refresh models from ${provider.name}: ${msg}`);
      }
    }
  }
}
