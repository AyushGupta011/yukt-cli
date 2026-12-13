import * as fs from 'fs';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';
import { pathToFileURL } from 'url';
import type ReactType from 'react';
import type { render as InkRender } from 'ink';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootstrap } from '../../apps/cli/src/bootstrap/index.js';
import { handleCommand } from '../../apps/cli/src/commands/slash-commands.js';
import { executeInteractivePrompt } from '../../apps/cli/src/commands/interactive.js';
import { FakeModel } from '../../packages/models/src/index.js';
import { ContinuePrompt } from '../../packages/tui/src/index.js';
import { createTestRuntime, TestRuntime } from '../helpers/test-runtime.js';

const tuiRequire = createRequire(
  pathToFileURL(path.resolve(process.cwd(), 'packages/tui/package.json')).href,
);
const React = tuiRequire('react') as typeof ReactType;
const inkModule = (await import(pathToFileURL(tuiRequire.resolve('ink')).href)) as {
  render: typeof InkRender;
};
const render = inkModule.render;

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '');
}

describe('Interactive iteration-limit UX, continuation, checkpoint resume, and session caps', () => {
  const tempDirs: string[] = [];
  let harness: TestRuntime | undefined;

  afterEach(() => {
    vi.useRealTimers();
    harness?.cleanup();
    harness = undefined;
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  function makeTempWorkspace() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-continue-'));
    tempDirs.push(tmp);
    const configDir = path.join(tmp, 'config');
    const workspaceDir = path.join(tmp, 'ws');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'notes.txt'), 'initial notes\n', 'utf8');
    return { tmp, configDir, workspaceDir };
  }

  it('shows progress summary on iteration limit and continues the SAME run by +20 on yes', async () => {
    const promptsSeen: Array<{
      used: number;
      limit: number;
      filesChanged: string[];
      todosCount: number;
      lastAction: string;
      summaryText: string;
    }> = [];

    harness = createTestRuntime({
      workspaceFiles: { 'app.ts': 'export const x = 1;\n' },
      limits: { maxAgentIterations: 2, maxToolCalls: 50 },
      budgetLimits: { maxAgentIterations: 2, maxToolCalls: 50 },
      fakeModel: {
        responses: [
          {
            toolCalls: [
              {
                id: 'tc1',
                name: 'todo',
                arguments: {
                  action: 'set',
                  todos: [{ id: 't1', content: 'Update app.ts', status: 'in_progress' }],
                },
              },
            ],
          },
          {
            toolCalls: [
              {
                id: 'tc2',
                name: 'edit_file',
                arguments: { path: 'app.ts', edits: [{ oldText: 'x = 1', newText: 'x = 2' }] },
              },
            ],
          },
          {
            toolCalls: [{ id: 'tc3', name: 'read_file', arguments: { path: 'app.ts' } }],
          },
          {
            content: 'Continued same run and verified x = 2.',
          },
        ],
      },
    });

    const ctx = harness.createContext('Update app.ts and verify');
    ctx.onIterationLimitReached = async (info) => {
      promptsSeen.push({
        used: info.used,
        limit: info.limit,
        filesChanged: info.filesChanged,
        todosCount: info.todos.length,
        lastAction: info.lastAction,
        summaryText: info.summaryText,
      });
      return true;
    };

    const dummyAgent = {
      id: 'supervisor',
      name: 'Supervisor',
      description: 'test supervisor',
      execute: async () => {
        throw new Error('should run via runtime');
      },
    };
    const result = await harness.runtime.runAgent(dummyAgent, ctx);

    expect(promptsSeen).toHaveLength(1);
    expect(promptsSeen[0]!.used).toBe(2);
    expect(promptsSeen[0]!.limit).toBe(2);
    expect(promptsSeen[0]!.filesChanged).toContain('app.ts');
    expect(promptsSeen[0]!.todosCount).toBe(1);
    expect(promptsSeen[0]!.lastAction).toContain('edit_file');

    expect(result.status).toBe('completed');
    expect(result.steps).toBe(4);
    expect(result.output).toContain('x = 2');
    expect(harness.safety.getBudgetLimits().maxAgentIterations).toBe(22);
    // Same run preserved context across extension (4 model requests in one run)
    expect(harness.fakeModel.getCallCount()).toBe(4);
  });

  it('stops cleanly without error on no, checkpoints session, and allows /resume or "continue" after exit', async () => {
    const { configDir, workspaceDir } = makeTempWorkspace();
    const fake1 = new FakeModel({
      responses: [
        {
          toolCalls: [
            {
              id: 'c1',
              name: 'todo',
              arguments: {
                action: 'set',
                todos: [{ id: 'step-1', content: 'Inspect notes.txt', status: 'in_progress' }],
              },
            },
          ],
        },
        {
          toolCalls: [
            { id: 'c2', name: 'read_file', arguments: { path: 'notes.txt' } },
          ],
        },
        { content: 'Should wait until resume/continue' },
      ],
    });

    const app1 = await bootstrap({ directory: workspaceDir, configDir, maxSteps: 2 });
    const savedSessionId = app1.sessionId;
    const errorsSet: Array<Error | string | null> = [];
    const messagesAdded: Array<{ role: string; content: string }> = [];

    const mockController = {
      addMessage: (m: { role: string; content: string }) => messagesAdded.push(m),
      setAgents: () => {},
      updateAgent: () => {},
      addToolExecution: () => {},
      updateTool: () => {},
      setTodos: () => {},
      appendStream: () => {},
      setStreaming: () => {},
      clearStream: () => {},
      setProcessing: () => {},
      requestPermission: () => {},
      clearPermission: () => {},
      setError: (e: Error | string | null) => errorsSet.push(e),
      clearError: () => {},
      addTokens: () => {},
      addCost: () => {},
      setMode: () => {},
      setContextMeter: () => {},
      incrementToolCalls: () => {},
      updateIterationBudget: () => {},
      setAvailableModels: () => {},
      setActiveModel: () => {},
    };

    try {
      app1.providerRegistry.register(fake1);
      await app1.modelRegistry.refreshFromProviders(app1.providerRegistry);
      app1.options.provider = fake1.id;
      app1.options.model = fake1.getModelInfo().id;

      await executeInteractivePrompt(
        'Check notes and finish later',
        app1,
        mockController as never,
        {
          onContinueIterations: async () => false,
        },
      );

      // Must NOT show a hard red error
      expect(errorsSet).toEqual([]);
      expect(messagesAdded.some((m) => m.content.includes('Paused') || m.content.includes('continue'))).toBe(true);
      const restored = app1.persistence?.loadSession(savedSessionId);
      expect(restored?.session.status).toBe('paused');
      expect((restored?.todos ?? []).length).toBe(1);
    } finally {
      await app1.shutdown();
    }

    // Now simulate restarting CLI cleanly and resuming via --resume AND typing "continue"
    const fake2 = new FakeModel({
      responses: [{ content: 'Resumed and completed notes inspection.' }],
    });
    const app2 = await bootstrap({
      directory: workspaceDir,
      configDir,
      resume: savedSessionId,
    });
    const messages2: Array<{ role: string; content: string }> = [];
    const errors2: Array<Error | string | null> = [];
    try {
      expect(app2.resumed).toBe(true);
      expect(app2.initialTodos).toHaveLength(1);
      app2.providerRegistry.register(fake2);
      await app2.modelRegistry.refreshFromProviders(app2.providerRegistry);
      app2.options.provider = fake2.id;
      app2.options.model = fake2.getModelInfo().id;

      await executeInteractivePrompt(
        'continue',
        app2,
        { ...mockController, addMessage: (m) => messages2.push(m), setError: (e) => errors2.push(e) } as never,
        {},
      );

      expect(errors2).toEqual([]);
      expect(messages2.some((m) => m.content.includes('Resumed and completed'))).toBe(true);
      // Verify resumed context included prior tool result from notes.txt
      const sentMsgs = fake2.recordedRequests[0]?.messages ?? [];
      expect(sentMsgs.some((m) => m.content.includes('initial notes'))).toBe(true);
    } finally {
      await app2.shutdown();
    }

    // Also test /resume command + "continue" without passing --resume CLI flag
    const fake3 = new FakeModel({
      responses: [{ content: 'Fresh restart continued latest session.' }],
    });
    const app3 = await bootstrap({ directory: workspaceDir, configDir });
    try {
      const resumeOut = await handleCommand(`/resume ${savedSessionId}`, app3);
      expect(resumeOut).toContain(savedSessionId);
      app3.providerRegistry.register(fake3);
      await app3.modelRegistry.refreshFromProviders(app3.providerRegistry);
      app3.options.provider = fake3.id;
      app3.options.model = fake3.getModelInfo().id;

      const messages3: Array<{ role: string; content: string }> = [];
      await executeInteractivePrompt(
        'continue',
        app3,
        { ...mockController, addMessage: (m) => messages3.push(m) } as never,
        {},
      );
      expect(messages3.some((m) => m.content.includes('Fresh restart continued'))).toBe(true);
    } finally {
      await app3.shutdown();
    }
  });

  it('keeps cost and wall-time caps session-level across two tasks and does NOT extend them on continuation', async () => {
    const { configDir, workspaceDir } = makeTempWorkspace();
    fs.writeFileSync(
      path.join(configDir, 'config.json'),
      JSON.stringify({
        pricing: {
          'fake-model': { inputPer1M: 1000, outputPer1M: 1000 },
        },
      }),
      'utf8',
    );

    const app = await bootstrap({
      directory: workspaceDir,
      configDir,
      maxSteps: 2,
      maxCost: 0.05, // Each FakeModel call uses 20 tokens -> $0.02 per call; 3+ calls across 2 tasks > $0.05
    });

    try {
      const fake = new FakeModel({
        responses: [
          {
            toolCalls: [{ id: 'tc_t1', name: 'read_file', arguments: { path: 'notes.txt' } }],
          },
          { content: 'Task 1 done (cost $0.04 across 2/2 iterations)' },
          {
            toolCalls: [{ id: 'tc_cost', name: 'read_file', arguments: { path: 'notes.txt' } }],
          },
          { content: 'Task 2 exceeds session cap.' },
        ],
      });
      const origStream = fake.stream.bind(fake);
      fake.stream = async function* (req) {
        await new Promise((r) => setTimeout(r, 15));
        yield* origStream(req);
      };
      app.providerRegistry.register(fake);
      await app.modelRegistry.refreshFromProviders(app.providerRegistry);
      app.options.provider = fake.id;
      app.options.model = fake.getModelInfo().id;

      const supervisor = app.agents.get('supervisor')!;

      // Task 1: uses 2 iterations ($0.04 <= $0.05) -> completes
      const ctx1 = await app.createAgentContext('Task 1', new AbortController().signal, () => {});
      const promptSpy = vi.fn(async () => true);
      ctx1.onIterationLimitReached = promptSpy;
      const res1 = await supervisor.execute(ctx1);
      expect(res1.status).toBe('completed');
      expect(app.safetyLayer.getBudgetUsage().agentIterations).toBe(2);
      expect(app.safetyLayer.getBudgetUsage().toolCalls).toBe(1);
      const costAfterTask1 = app.safetyLayer.getBudgetUsage().costUsd;
      const activeTimeAfterTask1 = app.safetyLayer.getActiveTimeMs();
      expect(costAfterTask1).toBeCloseTo(0.04, 6);
      expect(activeTimeAfterTask1).toBeGreaterThan(0);

      // Task 2: resets per-task iterations & tool calls to 0, while cumulative cost & active time do NOT reset
      const ctx2 = await app.createAgentContext('Task 2', new AbortController().signal, () => {});
      expect(app.safetyLayer.getBudgetUsage().agentIterations).toBe(0);
      expect(app.safetyLayer.getBudgetUsage().toolCalls).toBe(0);
      expect(app.safetyLayer.getBudgetUsage().costUsd).toBeCloseTo(costAfterTask1, 6);
      expect(app.safetyLayer.getActiveTimeMs()).toBe(activeTimeAfterTask1);

      ctx2.onIterationLimitReached = promptSpy;
      const res2 = await supervisor.execute(ctx2);
      expect(res2.status).toBe('budget_exceeded');
      expect(res2.budgetExceeded?.reason).toBe('cost');
      expect(app.safetyLayer.getBudgetUsage().costUsd).toBeGreaterThan(0.05);
      expect(app.safetyLayer.getActiveTimeMs()).toBeGreaterThan(activeTimeAfterTask1);
      // Continuation prompt must NEVER be invoked for cost cap
      expect(promptSpy).not.toHaveBeenCalled();
    } finally {
      await app.shutdown();
    }
  });

  it('renders ContinuePrompt progress summary and responds to y/N keys cleanly', async () => {
    const stdoutStream = new PassThrough();
    const stdinStream = new PassThrough();
    const chunks: string[] = [];
    stdoutStream.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    });
    const stdout = Object.assign(stdoutStream, { columns: 100, rows: 24 }) as unknown as NodeJS.WriteStream;
    const stdin = Object.assign(stdinStream, {
      isTTY: true,
      setRawMode: () => stdin,
      ref: () => stdin,
      unref: () => stdin,
    }) as unknown as NodeJS.ReadStream;

    const decisions: boolean[] = [];
    const instance = render(
      React.createElement(ContinuePrompt, {
        used: 40,
        limit: 40,
        defaultExtension: 20,
        filesChanged: ['src/app.ts'],
        todos: [{ id: '1', content: 'Finish tests', status: 'in_progress' }],
        lastAction: 'edit_file(src/app.ts)',
        onRespond: (cont: boolean) => decisions.push(cont),
      }),
      { stdin, stdout, stderr: stdout, debug: true, patchConsole: false, exitOnCtrlC: false },
    );

    await new Promise((r) => setTimeout(r, 40));
    const rendered = stripAnsi(chunks.join(''));
    expect(rendered).toContain('src/app.ts');
    expect(rendered).toContain('Finish tests');
    expect(rendered).toContain('Continue with +20 iterations? (y/N)');

    stdinStream.write('y');
    await new Promise((r) => setTimeout(r, 30));
    instance.unmount();

    expect(decisions).toEqual([true]);
  });
});
