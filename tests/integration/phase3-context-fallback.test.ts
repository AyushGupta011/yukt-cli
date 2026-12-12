import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrap } from '../../apps/cli/src/bootstrap/index.js';
import { handleCommand } from '../../apps/cli/src/commands/slash-commands.js';
import {
  FakeModel,
  ModelRegistry,
  ModelRouter,
  ProviderRegistry,
} from '../../packages/models/src/index.js';
import type { YuktEvent } from '../../packages/shared/src/index.js';
import { createTestRuntime, TestRuntime } from '../helpers/test-runtime.js';

describe('Phase 3B AgentRuntime compaction and fallback integration', () => {
  let harness: TestRuntime | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it('compacts long tool outputs and older turns through AgentRuntime without splitting tool_call/tool_result pairs', async () => {
    const bigContentA = 'ALPHA_CHUNK '.repeat(80);
    const bigContentB = 'BETA_CHUNK '.repeat(80);

    // Primary coding FakeModel has 3 tool turns + 1 final answer; summaryModel summarizes old history
    const summaryFake = new FakeModel({
      id: 'summary-fake',
      name: 'Summary Fake',
      modelId: 'summary-cheap-model',
      responses: [{ content: 'Summary: read file a.txt and b.txt.' }],
    });

    harness = createTestRuntime({
      workspaceFiles: {
        'a.txt': bigContentA,
        'b.txt': bigContentB,
      },
      limits: {
        maxAgentIterations: 10,
      },
      fakeModel: {
        responses: [
          {
            toolCalls: [{ id: 'tc_a', name: 'read_file', arguments: { path: 'a.txt' } }],
            usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
          },
          {
            toolCalls: [{ id: 'tc_b', name: 'read_file', arguments: { path: 'b.txt' } }],
            usage: { inputTokens: 350, outputTokens: 20, totalTokens: 370 },
          },
          {
            content: 'Completed reading files after compaction.',
            usage: { inputTokens: 150, outputTokens: 15, totalTokens: 165 },
          },
        ],
      },
    });

    const contextEvents: YuktEvent[] = [];
    harness.eventBus.on('context.updated', (ev) => contextEvents.push(ev));

    const ctx = harness.createContext('Read a.txt and b.txt');
    ctx.contextConfig = {
      maxTokens: 350,
      compactThresholdRatio: 0.6,
      keepRecentMessages: 2,
      summaryModel: 'summary-cheap-model',
    };
    ctx.summaryProvider = summaryFake;

    const agent = {
      id: 'test-agent',
      name: 'Test Agent',
      description: 'Test agent',
      execute: (c: typeof ctx) => harness!.runtime.runAgent(agent, c),
    };

    const result = await harness.runtime.runAgent(agent, ctx);
    expect(result.status).toBe('completed');
    expect(result.output).toContain('Completed reading files');

    // System prompt must NOT contain duplicated tool output blocks ("Tool read_file Result:")
    const finalReq = harness.fakeModel.recordedRequests[2]!;
    const sysMsg = finalReq.messages.find((m) => m.role === 'system');
    expect(sysMsg?.content).not.toContain('Tool read_file Result:');

    // Compaction event was emitted and summary model was invoked to summarize older turns
    expect(contextEvents.some((e) => e.type === 'context.updated' && e.compacted)).toBe(true);
    expect(summaryFake.recordedRequests.length).toBeGreaterThanOrEqual(1);
    expect(finalReq.messages.find((m) => m.role === 'system')?.content).toContain(
      'Summary: read file a.txt and b.txt.',
    );

    // Every assistant toolCall in finalReq has its paired tool message
    const toolMsgs = finalReq.messages.filter((m) => m.role === 'tool');
    const assistantCallIds = finalReq.messages
      .filter((m) => m.role === 'assistant' && m.toolCalls?.length)
      .flatMap((m) => m.toolCalls!.map((tc) => tc.id));
    expect(toolMsgs.map((m) => m.toolCallId)).toEqual(assistantCallIds);
  });

  it('fails over cleanly in AgentRuntime via ModelRouter when primary FakeModel injects 500 error', async () => {
    harness = createTestRuntime();
    const primary = new FakeModel({
      id: 'primary-fake',
      name: 'Primary',
      modelId: 'primary-model',
      failures: {
        1: { kind: '500', message: 'Primary 500 outage' },
        2: { kind: '500', message: 'Primary 500 outage' },
      },
    });
    const backup = new FakeModel({
      id: 'backup-fake',
      name: 'Backup',
      modelId: 'backup-model',
      responses: [{ content: 'Recovered cleanly via backup provider.' }],
    });

    const provReg = new ProviderRegistry();
    provReg.register(primary);
    provReg.register(backup);
    const modReg = new ModelRegistry();
    await modReg.refreshFromProviders(provReg);
    const router = new ModelRouter(modReg, provReg);

    const ctx = harness.createContext('Say hi');
    ctx.provider = primary;
    ctx.model = primary.getModelInfo();
    ctx.modelRouter = router;
    ctx.fallbackModels = ['backup-model'];

    const failedEvents: string[] = [];
    harness.eventBus.on('model.request.failed', (ev) => failedEvents.push(ev.error));

    const agent = {
      id: 'test-agent',
      name: 'Test Agent',
      description: 'Test agent',
      execute: (c: typeof ctx) => harness!.runtime.runAgent(agent, c),
    };

    const result = await harness.runtime.runAgent(agent, ctx);
    expect(result.status).toBe('completed');
    expect(result.output).toBe('Recovered cleanly via backup provider.');
    expect(failedEvents.some((e) => e.includes('Primary 500 outage'))).toBe(true);
    expect(backup.recordedRequests).toHaveLength(1);
  });

  it('wires /compact slash command to compact active session history and emit updated token meter', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-compact-cmd-'));
    const server = http.createServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'mock-chat' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        req.on('data', () => {});
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: 'Concise summary from /compact.' }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 },
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    await fsp.mkdir(path.join(tmp, '.yukt'), { recursive: true });
    await fsp.writeFile(
      path.join(tmp, '.yukt', 'config.json'),
      JSON.stringify({
        context: { maxTokens: 50000, compactThresholdRatio: 0.8, keepRecentMessages: 1 },
        providers: [
          {
            id: 'local-compact',
            name: 'Local Compact',
            type: 'openai-compatible',
            baseUrl: `http://127.0.0.1:${port}/v1`,
            apiKey: 'k',
            enabled: true,
          },
        ],
      }),
      'utf8',
    );

    let app: Awaited<ReturnType<typeof bootstrap>> | undefined;
    try {
      app = await bootstrap({
        directory: tmp,
        configDir: path.join(tmp, '.yukt-home'),
        provider: 'local-compact',
        model: 'mock-chat',
        trust: true,
      });
      const events: YuktEvent[] = [];
      app.eventBus.on('context.updated', (e) => events.push(e));

      const ctx1 = await app.createAgentContext(
        'First long user prompt asking about architecture details and tests '.repeat(5),
        new AbortController().signal,
        () => {},
      );
      ctx1.messages.push({ role: 'assistant', content: 'First long assistant reply '.repeat(6) });
      await app.createAgentContext('Second follow-up question', new AbortController().signal, () => {});

      const reply = await handleCommand('/compact', app);
      expect(typeof reply).toBe('string');
      expect(String(reply)).toContain('Compacted context:');
      expect(events.some((e) => e.type === 'context.updated' && e.compacted === true)).toBe(true);
    } finally {
      app?.db?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});
