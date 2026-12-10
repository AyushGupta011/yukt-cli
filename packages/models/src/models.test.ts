import { describe, it, expect, vi } from 'vitest';
import { ModelRegistry, ModelRouter, ProviderRegistry } from '@yukt/models';
import type { ModelInfo } from '@yukt/shared';
import type { LLMProvider, ModelCapabilities } from '@yukt/models';

function makeModel(id: string, provider: string, costTier: ModelInfo['costTier'], caps: Partial<ModelCapabilities> = {}): ModelInfo {
  return {
    id,
    name: id,
    provider,
    costTier,
    supportsTools: caps.supportsTools ?? true,
    supportsStreaming: caps.supportsStreaming ?? true,
    supportsVision: caps.supportsVision ?? false,
    supportsReasoning: caps.supportsReasoning ?? false,
    contextWindow: caps.maxContextWindow ?? 128000,
  };
}

function makeProvider(id: string, available = true): LLMProvider {
  return {
    id,
    name: id,
    initialize: vi.fn(),
    isAvailable: vi.fn().mockResolvedValue(available),
    listModels: vi.fn().mockResolvedValue([]),
    generate: vi.fn(),
    stream: vi.fn(),
    getCapabilities: vi.fn().mockReturnValue({}),
  } as unknown as LLMProvider;
}

describe('ModelRegistry', () => {
  it('registers and retrieves models', () => {
    const registry = new ModelRegistry();
    const model = makeModel('claude-3-5-sonnet', 'anthropic', 'high');
    registry.register(model);
    expect(registry.get('claude-3-5-sonnet')).toEqual(model);
  });

  it('lists all registered models', () => {
    const registry = new ModelRegistry();
    registry.register(makeModel('model-a', 'anthropic', 'high'));
    registry.register(makeModel('model-b', 'openai', 'medium'));
    expect(registry.list()).toHaveLength(2);
  });

  it('finds models by provider', () => {
    const registry = new ModelRegistry();
    registry.register(makeModel('model-a', 'anthropic', 'high'));
    registry.register(makeModel('model-b', 'openai', 'medium'));
    expect(registry.findByProvider('anthropic')).toHaveLength(1);
  });

  it('finds free models', () => {
    const registry = new ModelRegistry();
    registry.register(makeModel('model-a', 'ollama', 'local'));
    registry.register(makeModel('model-b', 'anthropic', 'high'));
    expect(registry.findFree()).toHaveLength(1);
    expect(registry.findFree()[0]!.id).toBe('model-a');
  });
});

describe('ModelRouter', () => {
  it('selects preferred model by ID', async () => {
    const registry = new ModelRegistry();
    const providerRegistry = new ProviderRegistry();
    const provider = makeProvider('anthropic');
    providerRegistry.register(provider);

    const model = makeModel('claude-3-5-sonnet', 'anthropic', 'high');
    registry.register(model);

    const router = new ModelRouter(registry, providerRegistry);
    const result = await router.route({
      taskComplexity: 'complex',
      requiresTools: true,
      requiresStreaming: true,
      requiresVision: false,
      preferredModel: 'claude-3-5-sonnet',
      freeMode: false,
    });

    expect(result.model.id).toBe('claude-3-5-sonnet');
    expect(result.provider.id).toBe('anthropic');
  });

  it('filters by free mode', async () => {
    const registry = new ModelRegistry();
    const providerRegistry = new ProviderRegistry();
    providerRegistry.register(makeProvider('ollama'));

    registry.register(makeModel('llama3', 'ollama', 'local'));
    registry.register(makeModel('claude-3-5-sonnet', 'anthropic', 'high'));

    const router = new ModelRouter(registry, providerRegistry);
    const result = await router.selectModel({ freeMode: true });
    expect(result.costTier).toBe('local');
  });

  it('throws when no models available', async () => {
    const registry = new ModelRegistry();
    const providerRegistry = new ProviderRegistry();
    const router = new ModelRouter(registry, providerRegistry);
    await expect(router.selectModel({})).rejects.toThrow('No models available');
  });
});
