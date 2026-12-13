import { afterEach, describe, expect, it } from 'vitest';
import { createTestRuntime, TestRuntime } from '../helpers/test-runtime.js';

describe('Budget overshoot regression and counter separation', () => {
  let harness: TestRuntime | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it('stops at 3/3 iterations when maxAgentIterations is 3 and never overshoots to 4 or 5', async () => {
    harness = createTestRuntime({
      workspaceFiles: { 'readme.txt': 'hello world' },
      limits: { maxAgentIterations: 3, maxToolCalls: 100 },
      budgetLimits: { maxAgentIterations: 3, maxToolCalls: 100 },
      fakeModel: {
        responses: [
          { toolCalls: [{ id: 'tc1', name: 'read_file', arguments: { path: 'readme.txt' } }] },
          { toolCalls: [{ id: 'tc2', name: 'read_file', arguments: { path: 'readme.txt' } }] },
          { toolCalls: [{ id: 'tc3', name: 'read_file', arguments: { path: 'readme.txt' } }] },
          { toolCalls: [{ id: 'tc4', name: 'read_file', arguments: { path: 'readme.txt' } }] },
          { content: 'Should never run iteration 4 or 5' },
        ],
      },
    });

    const result = await harness.run('Inspect readme repeatedly');

    expect(result.status).toBe('budget_exceeded');
    expect(result.steps).toBe(3);
    expect(harness.fakeModel.getCallCount()).toBe(3);
    expect(harness.safety.getBudgetUsage().agentIterations).toBe(3);
    expect(result.error).toContain('(3/3 iterations)');
    expect(result.error).not.toContain('4/3');
    expect(result.error).not.toContain('5/3');
    expect(result.budgetExceeded).toEqual({
      reason: 'iterations',
      limitName: 'maxAgentIterations',
      used: 3,
      limit: 3,
    });
  });

  it('checks tool call budget independently from agent iterations and reports tool calls used/limit', async () => {
    harness = createTestRuntime({
      workspaceFiles: { 'a.txt': 'alpha' },
      limits: { maxAgentIterations: 10, maxToolCalls: 2 },
      budgetLimits: { maxAgentIterations: 10, maxToolCalls: 2 },
      fakeModel: {
        responses: [
          {
            toolCalls: [
              { id: 'tc_a', name: 'read_file', arguments: { path: 'a.txt' } },
              { id: 'tc_b', name: 'read_file', arguments: { path: 'a.txt' } },
              { id: 'tc_c', name: 'read_file', arguments: { path: 'a.txt' } },
            ],
          },
          { content: 'Should not reach iteration 2' },
        ],
      },
    });

    const result = await harness.run('Batch 3 tool calls with maxToolCalls 2');

    expect(result.status).toBe('budget_exceeded');
    expect(harness.safety.getBudgetUsage().agentIterations).toBe(1);
    expect(harness.safety.getBudgetUsage().toolCalls).toBe(2);
    expect(result.error).toContain('(2/2 tool calls)');
    expect(result.budgetExceeded).toEqual({
      reason: 'tool_calls',
      limitName: 'maxToolCalls',
      used: 2,
      limit: 2,
    });
  });
});
