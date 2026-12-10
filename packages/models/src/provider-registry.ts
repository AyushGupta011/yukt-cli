import { LLMProvider, ProviderHealth } from './types.js';

export class ProviderRegistry {
  private providers: Map<string, LLMProvider> = new Map();

  register(provider: LLMProvider): void {
    this.providers.set(provider.id, provider);
  }

  get(id: string): LLMProvider | undefined {
    return this.providers.get(id);
  }

  list(): LLMProvider[] {
    return Array.from(this.providers.values());
  }

  remove(id: string): void {
    this.providers.delete(id);
  }

  async healthCheck(): Promise<ProviderHealth[]> {
    const checks = this.list().map(async (provider) => {
      const start = Date.now();
      try {
        const available = await provider.isAvailable();
        const latencyMs = Date.now() - start;
        let modelsCount = 0;
        if (available) {
          const models = await provider.listModels();
          modelsCount = models.length;
        }
        return {
          provider: provider.name,
          available,
          latencyMs,
          models: modelsCount
        };
      } catch (err) {
        return {
          provider: provider.name,
          available: false,
          error: err instanceof Error ? err.message : String(err)
        };
      }
    });

    return Promise.all(checks);
  }

  async getAvailable(): Promise<LLMProvider[]> {
    const availableProviders: LLMProvider[] = [];
    await Promise.all(
      this.list().map(async (provider) => {
        try {
          if (await provider.isAvailable()) {
            availableProviders.push(provider);
          }
        } catch {
          // Ignore failing providers
        }
      })
    );
    return availableProviders;
  }
}
