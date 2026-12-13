import { afterEach, describe, expect, it } from 'vitest';
import { SYSTEM_PROMPTS } from '../../packages/core/src/index.js';
import { AutoPermissionManager } from '../../packages/tools/src/index.js';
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
});
