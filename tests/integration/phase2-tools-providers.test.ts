import { afterEach, describe, expect, it } from 'vitest';
import { createTestRuntime, TestRuntime } from '../helpers/test-runtime.js';

describe('Phase 2 AgentRuntime tool error propagation and schema integration', () => {
  let harness: TestRuntime | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it('preserves BOTH output and error (exit code) in tool message returned to model on failed command (HIGH-06)', async () => {
    harness = createTestRuntime({
      fakeModel: {
        responses: [
          {
            toolCalls: [
              {
                id: 'tc_fail_cmd',
                name: 'execute_command',
                arguments: {
                  command: `node -e "console.log('PARTIAL_STDOUT'); console.error('FAIL_STDERR'); process.exit(2);"`,
                },
              },
            ],
          },
          { content: 'Handled command failure.' },
        ],
      },
    });

    const result = await harness.run('Run failing command');
    expect(result.status).toBe('completed');

    const secondReqMessages = harness.fakeModel.recordedRequests[1]?.messages ?? [];
    const toolMsg = secondReqMessages.find((m) => m.role === 'tool' && m.toolCallId === 'tc_fail_cmd');
    expect(toolMsg).toBeDefined();
    expect(toolMsg?.content).toContain('PARTIAL_STDOUT');
    expect(toolMsg?.content).toContain('FAIL_STDERR');
    expect(toolMsg?.content).toMatch(/code 2|exited with code 2/i);
  });
});
