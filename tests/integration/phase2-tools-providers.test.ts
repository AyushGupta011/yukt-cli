import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Tool } from '../../packages/tools/src/index.js';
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

  it('converts all 13 default tool schemas accurately, marking defaulted fields optional and keeping descriptions/enums/nested objects/arrays (MED-03)', async () => {
    harness = createTestRuntime({
      fakeModel: {
        responses: [{ content: 'ok' }],
      },
    });

    const customTool: Tool = {
      name: 'custom_complex',
      description: 'Complex schema test',
      inputSchema: z.object({
        mode: z.enum(['fast', 'thorough']).describe('Execution mode'),
        retries: z.number().int().default(2).describe('Retry count'),
        nested: z
          .object({
            tags: z.array(z.string().describe('Tag label')).describe('List of tags'),
            flag: z.boolean().describe('Feature flag'),
          })
          .describe('Nested config'),
      }),
      policy: {
        riskLevel: 'safe',
        requiresApproval: false,
        filesystemAccess: false,
        networkAccess: false,
        destructive: false,
        timeoutMs: 1000,
        maxOutputBytes: 1000,
      },
      execute: async () => ({ success: true, output: 'ok', durationMs: 0 }),
    };
    harness.toolGateway.register(customTool);

    await harness.run('Check tools');

    const tools = harness.fakeModel.recordedRequests[0]?.tools ?? [];
    expect(tools.length).toBe(14); // 13 default tools + custom_complex

    // Verify all 13 default tools are present with valid JSON Schema object definitions
    const defaultNames = [
      'read_file',
      'write_file',
      'edit_file',
      'list_directory',
      'search_files',
      'search_code',
      'execute_command',
      'git_status',
      'git_diff',
      'git_log',
      'git_branch',
      'git_commit',
      'git_push',
    ];
    for (const name of defaultNames) {
      const def = tools.find((t) => t.name === name);
      expect(def).toBeDefined();
      expect(def?.parameters).toMatchObject({ type: 'object' });
    }

    // Defaulted fields in default tools must NOT be required
    const listDir = tools.find((t) => t.name === 'list_directory')?.parameters as {
      required?: string[];
      properties?: Record<string, Record<string, unknown>>;
    };
    expect(listDir.required).toEqual(['path']);
    expect(listDir.properties?.recursive?.default).toBe(false);
    expect(listDir.properties?.maxDepth?.default).toBe(3);

    const searchCode = tools.find((t) => t.name === 'search_code')?.parameters as {
      required?: string[];
      properties?: Record<string, Record<string, unknown>>;
    };
    expect(searchCode.required).toEqual(['query']);

    const execCmd = tools.find((t) => t.name === 'execute_command')?.parameters as {
      required?: string[];
    };
    expect(execCmd.required).toEqual(['command']);

    // Custom nested schema checks: defaults optional, descriptions/enums/arrays preserved
    const complex = tools.find((t) => t.name === 'custom_complex')?.parameters as {
      required?: string[];
      properties: {
        mode: { type: string; enum: string[]; description?: string };
        retries: { type: string; default?: number; description?: string };
        nested: {
          type: string;
          description?: string;
          required?: string[];
          properties: {
            tags: { type: string; description?: string; items?: { type: string; description?: string } };
            flag: { type: string; description?: string };
          };
        };
      };
    };
    expect(complex.required).toContain('mode');
    expect(complex.required).toContain('nested');
    expect(complex.required).not.toContain('retries');
    expect(complex.properties.mode).toMatchObject({
      type: 'string',
      enum: ['fast', 'thorough'],
      description: 'Execution mode',
    });
    expect(complex.properties.retries).toMatchObject({
      description: 'Retry count',
      default: 2,
    });
    expect(complex.properties.nested.description).toBe('Nested config');
    expect(complex.properties.nested.required).toEqual(['tags', 'flag']);
    expect(complex.properties.nested.properties.tags.description).toBe('List of tags');
    expect(complex.properties.nested.properties.tags.items?.description).toBe('Tag label');
    expect(complex.properties.nested.properties.flag.description).toBe('Feature flag');
  });
});
