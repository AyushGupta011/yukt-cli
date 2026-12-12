import { describe, it, expect, vi } from 'vitest';
import {
  CancellationError,
  FakeModel,
  ModelRegistry,
  ModelRouter,
  ProviderError,
  ProviderRegistry,
} from '@yukt/models';
import type { ModelInfo } from '@yukt/shared';
import type { LLMProvider, ModelCapabilities, StreamEvent } from '@yukt/models';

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

describe('FakeModel', () => {
  it('returns scripted ordered responses and records requests', async () => {
    const fake = new FakeModel({
      responses: [
        { content: 'first', usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 } },
        {
          content: '',
          toolCalls: [{ id: 'tc_1', name: 'read_file', arguments: { path: 'a.ts' } }],
          usage: { inputTokens: 12, outputTokens: 8, totalTokens: 20 },
        },
      ],
    });

    const r1 = await fake.generate({
      model: 'fake-model',
      messages: [{ role: 'user', content: 'hello' }],
    });
    const r2 = await fake.generate({
      model: 'fake-model',
      messages: [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'first' },
        { role: 'user', content: 'read a.ts' },
      ],
      tools: [{ name: 'read_file', description: 'Read file', parameters: { type: 'object' } }],
    });

    expect(r1.content).toBe('first');
    expect(r1.usage).toEqual({ inputTokens: 5, outputTokens: 2, totalTokens: 7 });
    expect(r2.toolCalls).toHaveLength(1);
    expect(r2.finishReason).toBe('tool_calls');
    expect(fake.recordedRequests).toHaveLength(2);
    expect(fake.recordedRequests[0]?.messages).toHaveLength(1);
    expect(fake.recordedRequests[1]?.tools?.[0]?.name).toBe('read_file');
  });

  it('streams tool_call_delta events with id and index on every chunk and reports usage', async () => {
    const fake = new FakeModel({
      responses: [
        {
          content: 'Working on it',
          chunkSize: 5,
          toolCalls: [{ id: 'call_42', name: 'read_file', arguments: { path: 'src/index.ts' } }],
          usage: { inputTokens: 15, outputTokens: 9, totalTokens: 24 },
        },
      ],
    });

    const events: StreamEvent[] = [];
    for await (const ev of fake.stream({
      model: 'fake-model',
      messages: [{ role: 'user', content: 'check index' }],
    })) {
      events.push(ev);
    }

    const deltas = events.filter((e) => e.type === 'tool_call_delta');
    expect(deltas.length).toBeGreaterThan(1);
    for (const d of deltas) {
      expect(d.toolCall?.id).toBe('call_42');
      expect(d.toolCall?.index).toBe(0);
      expect(typeof d.toolCall?.arguments).toBe('string');
    }
    const usageEvent = events.find((e) => e.type === 'usage');
    expect(usageEvent?.usage).toEqual({ inputTokens: 15, outputTokens: 9, totalTokens: 24 });
  });

  it('injects failures by 1-based call number (429, 500, timeout, abort)', async () => {
    const fake = new FakeModel({
      responses: [{ content: 'recovered' }],
      failures: {
        1: { kind: '429' },
        2: { kind: '500' },
        3: { kind: 'timeout' },
        4: { kind: 'abort' },
      },
    });

    const req = { model: 'fake-model', messages: [{ role: 'user' as const, content: 'hi' }] };
    await expect(fake.generate(req)).rejects.toThrowError(ProviderError);
    await expect(fake.generate(req)).rejects.toThrowError(/500/);
    await expect(fake.generate(req)).rejects.toThrowError(/timed out/);
    await expect(fake.generate(req)).rejects.toThrowError(CancellationError);

    const ok = await fake.generate(req);
    expect(ok.content).toBe('recovered');
  });
});
