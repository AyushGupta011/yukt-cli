import { afterEach, describe, expect, it } from 'vitest';
import { createTestRuntime, TestRuntime } from '../helpers/test-runtime.js';

describe('AgentRuntime smoke tests', () => {
  let harness: TestRuntime | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it('completes a text-only turn deterministically', async () => {
    harness = createTestRuntime({
      fakeModel: {
        responses: [{ content: 'Hello from Yukt' }],
      },
    });

    const result = await harness.run('Say hello');

    expect(result.status).toBe('completed');
    expect(result.output.trim()).toBe('Hello from Yukt');
    expect(result.toolCalls).toBe(0);
    expect(result.tokensUsed.totalTokens).toBe(20);
    expect(harness.fakeModel.recordedRequests).toHaveLength(1);
  });

  it('executes a tool call and returns the final answer', async () => {
    harness = createTestRuntime({
      workspaceFiles: {
        'hello.txt': 'hello world from fixture',
      },
      fakeModel: {
        responses: [
          {
            toolCalls: [
              { id: 'tc_read_1', name: 'read_file', arguments: { path: 'hello.txt' } },
            ],
          },
          {
            content: 'File says: hello world from fixture',
          },
        ],
      },
    });

    const result = await harness.run('Read hello.txt');

    expect(result.status).toBe('completed');
    expect(result.toolCalls).toBe(1);
    expect(result.output.trim()).toBe('File says: hello world from fixture');
    expect(harness.fakeModel.recordedRequests).toHaveLength(2);
    const secondReqMessages = harness.fakeModel.recordedRequests[1]?.messages ?? [];
    const toolMsg = secondReqMessages.find((m) => m.role === 'tool');
    expect(toolMsg?.toolCallId).toBe('tc_read_1');
    expect(toolMsg?.content).toContain('hello world from fixture');
  });

  it('returns failed status on scripted provider failure', async () => {
    harness = createTestRuntime({
      fakeModel: {
        failures: {
          1: { kind: '500', message: 'Upstream 500 error' },
          2: { kind: '500', message: 'Upstream 500 error' },
        },
      },
    });

    const result = await harness.run('Trigger failure');

    expect(result.status).toBe('failed');
    expect(result.error).toContain('500');
  });
});
