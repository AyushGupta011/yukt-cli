import { afterEach, describe, expect, it } from 'vitest';
import { SYSTEM_PROMPTS } from '../../packages/core/src/index.js';
import type { YuktEvent } from '../../packages/shared/src/index.js';
import { AutoPermissionManager, DefaultPermissionManager } from '../../packages/tools/src/index.js';
import { createTestRuntime, TestRuntime } from '../helpers/test-runtime.js';

describe('Parallel independent tool calls and system prompt guidance', () => {
  let harness: TestRuntime | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it('executes multiple read_file calls concurrently in one iteration and preserves result order', async () => {
    harness = createTestRuntime({
      workspaceFiles: {
        'f1.txt': 'content-1',
        'f2.txt': 'content-2',
        'f3.txt': 'content-3',
        'f4.txt': 'content-4',
      },
      fakeModel: {
        responses: [
          {
            toolCalls: [
              { id: 'r1', name: 'read_file', arguments: { path: 'f1.txt' } },
              { id: 'r2', name: 'read_file', arguments: { path: 'f2.txt' } },
              { id: 'r3', name: 'read_file', arguments: { path: 'f3.txt' } },
              { id: 'r4', name: 'read_file', arguments: { path: 'f4.txt' } },
            ],
          },
          { content: 'Read all 4 files in one iteration.' },
        ],
      },
    });

    let inFlight = 0;
    let maxInFlight = 0;
    const origExecute = harness.toolGateway.execute.bind(harness.toolGateway);
    harness.toolGateway.execute = async (name, input, ctx) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 40));
      try {
        return await origExecute(name, input, ctx);
      } finally {
        inFlight -= 1;
      }
    };

    const result = await harness.run('Read all four files');

    expect(result.status).toBe('completed');
    expect(result.steps).toBe(2);
    expect(result.toolCalls).toBe(4);
    expect(maxInFlight).toBe(4);

    const secondReqMessages = harness.fakeModel.recordedRequests[1]?.messages ?? [];
    const toolMsgs = secondReqMessages.filter((m) => m.role === 'tool');
    expect(toolMsgs.map((m) => m.toolCallId)).toEqual(['r1', 'r2', 'r3', 'r4']);
    expect(toolMsgs[0]?.content).toContain('content-1');
    expect(toolMsgs[3]?.content).toContain('content-4');
  });

  it('serializes mutating tools as barriers so subsequent reads see written content', async () => {
    harness = createTestRuntime({
      permissions: new AutoPermissionManager(),
      workspaceFiles: {
        'a.txt': 'before',
      },
      fakeModel: {
        responses: [
          {
            toolCalls: [
              { id: 'p1', name: 'read_file', arguments: { path: 'a.txt' } },
              { id: 'p2', name: 'write_file', arguments: { path: 'b.txt', content: 'after-write' } },
              { id: 'p3', name: 'read_file', arguments: { path: 'b.txt' } },
            ],
          },
          { content: 'Done with barrier order.' },
        ],
      },
    });

    const result = await harness.run('Read a, write b, then read b');

    expect(result.status).toBe('completed');
    const secondReqMessages = harness.fakeModel.recordedRequests[1]?.messages ?? [];
    const toolMsgs = secondReqMessages.filter((m) => m.role === 'tool');
    expect(toolMsgs.map((m) => m.toolCallId)).toEqual(['p1', 'p2', 'p3']);
    expect(toolMsgs[0]?.content).toContain('before');
    expect(toolMsgs[2]?.content).toContain('after-write');
  });

  it('enforces maxToolCalls without overshoot across a parallel batch and keeps paired tool results', async () => {
    harness = createTestRuntime({
      workspaceFiles: {
        'f1.txt': 'one',
        'f2.txt': 'two',
        'f3.txt': 'three',
      },
      limits: { maxAgentIterations: 10, maxToolCalls: 2 },
      budgetLimits: { maxAgentIterations: 10, maxToolCalls: 2 },
      fakeModel: {
        responses: [
          {
            toolCalls: [
              { id: 't1', name: 'read_file', arguments: { path: 'f1.txt' } },
              { id: 't2', name: 'read_file', arguments: { path: 'f2.txt' } },
              { id: 't3', name: 'read_file', arguments: { path: 'f3.txt' } },
            ],
          },
          { content: 'Should stop at tool limit' },
        ],
      },
    });

    const ctx = harness.createContext('Read 3 files with maxToolCalls 2');
    const dummyAgent = {
      id: 'supervisor',
      name: 'Supervisor',
      description: 'test',
      execute: async () => {
        throw new Error('unused');
      },
    };
    const result = await harness.runtime.runAgent(dummyAgent, ctx);

    expect(result.status).toBe('budget_exceeded');
    expect(harness.safety.getBudgetUsage().toolCalls).toBe(2);
    const toolResults = ctx.messages.filter((m) => m.role === 'tool');
    expect(toolResults.map((m) => m.toolCallId)).toEqual(['t1', 't2', 't3']);
  });

  it('instructs the model in system prompts to batch independent calls and use the todo tool', () => {
    const prompt = SYSTEM_PROMPTS.supervisor.toLowerCase();
    expect(prompt).toMatch(/batch|parallel/);
    expect(prompt).toContain('todo');
    expect(SYSTEM_PROMPTS.planner.toLowerCase()).toMatch(/batch|parallel/);
    expect(SYSTEM_PROMPTS.coder.toLowerCase()).toContain('todo');
  });

  it('evaluates policy individually in a parallel batch ([package.json, .env]), preserves order, and counts maxToolCalls accurately', async () => {
    harness = createTestRuntime({
      workspaceFiles: {
        'package.json': '{"name":"sample-app"}\n',
        '.env': 'API_SECRET=super-secret-do-not-leak\n',
      },
      limits: { maxAgentIterations: 5, maxToolCalls: 2 },
      budgetLimits: { maxAgentIterations: 5, maxToolCalls: 2 },
      fakeModel: {
        responses: [
          {
            toolCalls: [
              { id: 'r_pkg', name: 'read_file', arguments: { path: 'package.json' } },
              { id: 'r_env', name: 'read_file', arguments: { path: '.env' } },
            ],
          },
          { content: 'Handled mixed policy batch safely.' },
        ],
      },
    });

    const policyEvents: Array<{ toolName: string; decision: string }> = [];
    harness.eventBus.on('policy.decision', (e: Extract<YuktEvent, { type: 'policy.decision' }>) => {
      policyEvents.push({ toolName: e.toolName, decision: e.decision });
    });

    const result = await harness.run('Read package.json and .env');

    expect(result.status).toBe('completed');
    expect(result.toolCalls).toBe(2);
    expect(harness.safety.getBudgetUsage().toolCalls).toBe(2);
    expect(policyEvents).toEqual([
      { toolName: 'read_file', decision: 'allow' },
      { toolName: 'read_file', decision: 'deny' },
    ]);

    const secondReqMessages = harness.fakeModel.recordedRequests[1]?.messages ?? [];
    const toolMsgs = secondReqMessages.filter((m) => m.role === 'tool');
    expect(toolMsgs.map((m) => m.toolCallId)).toEqual(['r_pkg', 'r_env']);
    expect(toolMsgs[0]?.content).toContain('sample-app');
    expect(toolMsgs[1]?.content).toContain('blocked by policy');
    expect(toolMsgs[1]?.content).not.toContain('super-secret-do-not-leak');
  });

  it('never runs read-only calls whose policy decision is ask in parallel with other calls', async () => {
    let promptInFlight = 0;
    let maxPromptInFlight = 0;
    const promptOrder: string[] = [];

    const permissions = new DefaultPermissionManager(
      async (_tool, input) => {
        const argPath = String((input as { path?: string }).path ?? '');
        promptInFlight += 1;
        maxPromptInFlight = Math.max(maxPromptInFlight, promptInFlight);
        promptOrder.push(`start:${argPath}`);
        await new Promise((r) => setTimeout(r, 30));
        promptOrder.push(`end:${argPath}`);
        promptInFlight -= 1;
        return 'allow';
      },
      'ask',
      'edit',
    );

    harness = createTestRuntime({
      permissions,
      workspaceFiles: {
        '.yukt/policy.yaml': [
          'rules:',
          '  - tool: read_file',
          '    path: "ask-*.txt"',
          '    action: ask',
          '    reason: Prompt before reading sensitive notes',
        ].join('\n'),
        'ok-1.txt': 'public-1',
        'ask-1.txt': 'ask-content-1',
        'ask-2.txt': 'ask-content-2',
        'ok-2.txt': 'public-2',
      },
      fakeModel: {
        responses: [
          {
            toolCalls: [
              { id: 'c_ok1', name: 'read_file', arguments: { path: 'ok-1.txt' } },
              { id: 'c_ask1', name: 'read_file', arguments: { path: 'ask-1.txt' } },
              { id: 'c_ask2', name: 'read_file', arguments: { path: 'ask-2.txt' } },
              { id: 'c_ok2', name: 'read_file', arguments: { path: 'ok-2.txt' } },
            ],
          },
          { content: 'All four reads done safely.' },
        ],
      },
    });

    let gatewayInFlight = 0;
    let inFlightAtAskPrompt = 0;
    harness.policyEngine.addRule({
      tool: 'read_file',
      pattern: 'ask-*.txt',
      path: 'ask-*.txt',
      decision: 'ask',
      reason: 'Prompt before reading ask-* files',
    });
    const origExecute = harness.toolGateway.execute.bind(harness.toolGateway);
    harness.toolGateway.execute = async (name, input, ctx) => {
      gatewayInFlight += 1;
      const argPath = String((input as { path?: string })?.path ?? '');
      if (argPath.startsWith('ask-')) {
        inFlightAtAskPrompt = Math.max(inFlightAtAskPrompt, gatewayInFlight);
      }
      await new Promise((r) => setTimeout(r, 20));
      try {
        return await origExecute(name, input, ctx);
      } finally {
        gatewayInFlight -= 1;
      }
    };

    const result = await harness.run('Read ok and ask files');

    expect(result.status).toBe('completed');
    expect(maxPromptInFlight).toBe(1);
    expect(inFlightAtAskPrompt).toBe(1);
    expect(promptOrder).toEqual([
      'start:ask-1.txt',
      'end:ask-1.txt',
      'start:ask-2.txt',
      'end:ask-2.txt',
    ]);

    const secondReqMessages = harness.fakeModel.recordedRequests[1]?.messages ?? [];
    const toolMsgs = secondReqMessages.filter((m) => m.role === 'tool');
    expect(toolMsgs.map((m) => m.toolCallId)).toEqual(['c_ok1', 'c_ask1', 'c_ask2', 'c_ok2']);
    expect(toolMsgs[0]?.content).toContain('public-1');
    expect(toolMsgs[1]?.content).toContain('ask-content-1');
    expect(toolMsgs[2]?.content).toContain('ask-content-2');
    expect(toolMsgs[3]?.content).toContain('public-2');
  });

  it('emits tool completion events in call order even when the second parallel read settles first', async () => {
    harness = createTestRuntime({
      workspaceFiles: {
        'slow.txt': 'slow-content',
      },
      fakeModel: {
        responses: [
          {
            toolCalls: [
              { id: 'ordered_1', name: 'read_file', arguments: { path: 'slow.txt' } },
              { id: 'ordered_2', name: 'read_file', arguments: { path: 'missing.txt' } },
            ],
          },
          { content: 'Finished parallel reads.' },
        ],
      },
    });

    const origExecute = harness.toolGateway.execute.bind(harness.toolGateway);
    harness.toolGateway.execute = async (name, input, ctx) => {
      const argPath = String((input as { path?: string })?.path ?? '');
      if (argPath === 'slow.txt') {
        await new Promise((r) => setTimeout(r, 35));
      }
      return origExecute(name, input, ctx);
    };

    const started: string[] = [];
    const finished: string[] = [];
    harness.eventBus.on('tool.started', (e) => {
      if (e.toolCallId) started.push(e.toolCallId);
    });
    harness.eventBus.on('tool.completed', (e) => {
      if (e.toolCallId) finished.push(e.toolCallId);
    });
    harness.eventBus.on('tool.failed', (e) => {
      if (e.toolCallId) finished.push(e.toolCallId);
    });

    const result = await harness.run('Read slow and missing files');

    expect(result.status).toBe('completed');
    expect(started).toEqual(['ordered_1', 'ordered_2']);
    expect(finished).toEqual(['ordered_1', 'ordered_2']);
  });
});
