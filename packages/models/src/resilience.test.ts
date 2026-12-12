import * as http from 'http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CancellationError,
  FakeModel,
  fetchWithRetry,
  GenericOpenAIProvider,
  ModelRegistry,
  ModelRouter,
  parseRetryAfterMs,
  ProviderRegistry,
} from './index.js';

describe('Resilience: shared HTTP transport & ModelRouter fallback (HIGH-01)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('retries 429 (honoring Retry-After), 5xx, network reset, and timeout, and NEVER retries other 4xx or aborts', async () => {
    const serverHits: string[] = [];
    let attempt500 = 0;
    let attempt429 = 0;

    const server = http.createServer((req, res) => {
      serverHits.push(req.url ?? '');
      if (req.url === '/retry500/v1/chat/completions') {
        attempt500++;
        if (attempt500 < 3) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'bad gateway' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: 'ok after 5xx' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        );
        return;
      }

      if (req.url === '/retry429/v1/chat/completions') {
        attempt429++;
        if (attempt429 === 1) {
          res.writeHead(429, {
            'Content-Type': 'application/json',
            'Retry-After': '0',
          });
          res.end(JSON.stringify({ error: { message: 'rate limited' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: 'ok after 429' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        );
        return;
      }

      if (req.url === '/fail401/v1/chat/completions') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'unauthorized' } }));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    try {
      const p500 = new GenericOpenAIProvider(
        'p500',
        'P500',
        `http://127.0.0.1:${port}/retry500/v1`,
        'key',
      );
      const r500 = await p500.generate({
        model: 'm1',
        messages: [{ role: 'user', content: 'hi' }],
      });
      expect(r500.content).toBe('ok after 5xx');
      expect(attempt500).toBe(3);

      const p429 = new GenericOpenAIProvider(
        'p429',
        'P429',
        `http://127.0.0.1:${port}/retry429/v1`,
        'key',
      );
      const r429 = await p429.generate({
        model: 'm1',
        messages: [{ role: 'user', content: 'hi' }],
      });
      expect(r429.content).toBe('ok after 429');
      expect(attempt429).toBe(2);

      const p401 = new GenericOpenAIProvider(
        'p401',
        'P401',
        `http://127.0.0.1:${port}/fail401/v1`,
        'key',
      );
      await expect(
        p401.generate({ model: 'm1', messages: [{ role: 'user', content: 'hi' }] }),
      ).rejects.toThrow(/401/);
      const hits401 = serverHits.filter((u) => u === '/fail401/v1/chat/completions').length;
      expect(hits401).toBe(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('respects AbortSignal immediately and stops retrying when aborted', async () => {
    const controller = new AbortController();
    let calls = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        calls++;
        if (calls === 1) {
          controller.abort();
          if (init?.signal?.aborted) {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            throw err;
          }
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: 'never' } }] }), {
          status: 500,
        });
      }),
    );

    const provider = new GenericOpenAIProvider('abort-p', 'AbortP', 'http://localhost:9999/v1', 'k');
    await expect(
      provider.generate({
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        signal: controller.signal,
      }),
    ).rejects.toThrow(CancellationError);
    expect(calls).toBe(1);
  });

  it('routes through ModelRouter fallback chain with FakeModel failure injection and records fallback reasons', async () => {
    const primary = new FakeModel({
      id: 'primary-fake',
      name: 'Primary',
      modelId: 'primary-model',
      failures: { 1: { kind: '500', message: 'Primary overloaded' } },
    });
    const backup = new FakeModel({
      id: 'backup-fake',
      name: 'Backup',
      modelId: 'backup-model',
      responses: [{ content: 'Served by backup model' }],
    });

    const providerRegistry = new ProviderRegistry();
    providerRegistry.register(primary);
    providerRegistry.register(backup);

    const modelRegistry = new ModelRegistry();
    await modelRegistry.refreshFromProviders(providerRegistry);

    const router = new ModelRouter(modelRegistry, providerRegistry);
    const outcome = await router.executeWithFallback(
      {
        taskComplexity: 'moderate',
        requiresTools: true,
        requiresStreaming: true,
        requiresVision: false,
        preferredModel: 'primary-model',
        fallbackModels: ['backup-model'],
        freeMode: false,
      },
      async ({ provider, model }) =>
        provider.generate({
          model: model.id,
          messages: [{ role: 'user', content: 'hello' }],
        }),
    );

    expect(outcome.provider.id).toBe('backup-fake');
    expect(outcome.model.id).toBe('backup-model');
    expect(outcome.value.content).toBe('Served by backup model');
    expect(outcome.fallbacks).toHaveLength(1);
    expect(outcome.fallbacks[0]).toMatchObject({
      provider: 'primary-fake',
      model: 'primary-model',
    });
    expect(outcome.fallbacks[0]!.reason).toContain('Primary overloaded');
  });

  it('routes ModelRouter fallback chain against a local mock HTTP server when primary returns 401/500 and secondary succeeds', async () => {
    let primaryHits = 0;
    let secondaryHits = 0;
    const server = http.createServer((req, res) => {
      if (req.url === '/primary/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'http-primary' }] }));
        return;
      }
      if (req.url === '/secondary/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'http-secondary' }] }));
        return;
      }
      if (req.url === '/primary/v1/chat/completions') {
        primaryHits++;
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'forbidden on primary' } }));
        return;
      }
      if (req.url === '/secondary/v1/chat/completions') {
        secondaryHits++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: 'secondary HTTP ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const p1 = new GenericOpenAIProvider(
        'http-p1',
        'Primary HTTP',
        `http://127.0.0.1:${port}/primary/v1`,
        'k1',
      );
      const p2 = new GenericOpenAIProvider(
        'http-p2',
        'Secondary HTTP',
        `http://127.0.0.1:${port}/secondary/v1`,
        'k2',
      );
      const provReg = new ProviderRegistry();
      provReg.register(p1);
      provReg.register(p2);

      const modReg = new ModelRegistry();
      await modReg.refreshFromProviders(provReg);

      const router = new ModelRouter(modReg, provReg);
      const result = await router.executeWithFallback(
        {
          taskComplexity: 'moderate',
          requiresTools: true,
          requiresStreaming: true,
          requiresVision: false,
          preferredModel: 'http-primary',
          fallbackModels: ['http-secondary'],
          freeMode: false,
        },
        ({ provider, model }) =>
          provider.generate({
            model: model.id,
            messages: [{ role: 'user', content: 'test' }],
          }),
      );

      expect(primaryHits).toBe(1); // Non-retryable 403 failed immediately and fell back
      expect(secondaryHits).toBe(1);
      expect(result.value.content).toBe('secondary HTTP ok');
      expect(result.fallbacks).toHaveLength(1);
      expect(result.fallbacks[0]!.reason).toContain('403');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('retries ECONNRESET network errors and request timeouts, honors Retry-After date/seconds, and aborts sleep immediately', async () => {
    // 1. Retry ECONNRESET then succeed
    let netCalls = 0;
    const netRes = await fetchWithRetry(
      'https://example.test/v1/chat',
      {
        baseDelayMs: 1,
        jitterRatio: 0,
        fetchFn: async () => {
          netCalls++;
          if (netCalls === 1) {
            const err = new Error('socket hang up') as NodeJS.ErrnoException;
            err.code = 'ECONNRESET';
            throw err;
          }
          return new Response('ok', { status: 200 });
        },
      },
      'test-prov',
    );
    expect(netRes.status).toBe(200);
    expect(netCalls).toBe(2);

    // 2. Retry timeout then succeed
    let timeoutCalls = 0;
    const timeoutRes = await fetchWithRetry(
      'https://example.test/v1/chat',
      {
        timeoutMs: 25,
        baseDelayMs: 1,
        jitterRatio: 0,
        fetchFn: (_url, init) =>
          new Promise<Response>((resolve, reject) => {
            timeoutCalls++;
            if (timeoutCalls === 1) {
              init?.signal?.addEventListener('abort', () => {
                const err = new Error('Aborted');
                err.name = 'AbortError';
                reject(err);
              });
              return;
            }
            resolve(new Response('ok after timeout', { status: 200 }));
          }),
      },
      'test-prov',
    );
    expect(timeoutRes.status).toBe(200);
    expect(timeoutCalls).toBe(2);

    // 3. Retry-After parsing (seconds + HTTP-date)
    expect(parseRetryAfterMs('3')).toBe(3000);
    const futureDate = new Date(1_700_000_010_000).toUTCString();
    expect(parseRetryAfterMs(futureDate, 1_700_000_000_000)).toBe(10_000);

    // 4. Aborts mid-backoff sleep immediately without waiting 5s
    const abortCtrl = new AbortController();
    const start = Date.now();
    setTimeout(() => abortCtrl.abort(), 15);
    await expect(
      fetchWithRetry(
        'https://example.test/v1/chat',
        {
          baseDelayMs: 5000,
          signal: abortCtrl.signal,
          fetchFn: async () => new Response('rate limited', { status: 429 }),
        },
        'test-prov',
      ),
    ).rejects.toThrow(CancellationError);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
