import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { z } from 'zod';
import type { Tool } from '../../packages/tools/src/index.js';
import { bootstrap } from '../../apps/cli/src/bootstrap/index.js';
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
    expect(tools.length).toBe(16); // 15 default tools (incl. web_fetch & todo) + custom_complex

    // Verify all 15 default tools are present with valid JSON Schema object definitions
    const defaultNames = [
      'read_file',
      'write_file',
      'edit_file',
      'list_directory',
      'search_files',
      'search_code',
      'execute_command',
      'web_fetch',
      'todo',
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

  it('boots custom baseUrl openai-compatible and nvidia providers end-to-end against a local mock HTTP server (HIGH-08)', async () => {
    const tempDirs: string[] = [];
    let callCount = 0;
    const server = http.createServer((req, res) => {
      if (req.url === '/v1/models' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'custom-mock-model' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          callCount++;
          const parsed = JSON.parse(body) as { stream?: boolean; messages?: Array<{ role: string }> };
          if (parsed.stream) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            if (callCount === 1) {
              res.write(
                `data: ${JSON.stringify({
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: 'call_http_1',
                            function: { name: 'read_file', arguments: '{"path":"note.txt"}' },
                          },
                        ],
                      },
                    },
                  ],
                })}\n\n`,
              );
              res.write('data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14}}\n\n');
              res.write('data: [DONE]\n\n');
            } else {
              res.write(
                `data: ${JSON.stringify({
                  choices: [{ delta: { content: 'Read via local mock HTTP server.' } }],
                })}\n\n`,
              );
              res.write('data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":6,"total_tokens":18}}\n\n');
              res.write('data: [DONE]\n\n');
            }
            res.end();
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-custom-provider-'));
    tempDirs.push(ws);
    const prevConfigDirEnv = process.env.YUKT_CONFIG_DIR;
    process.env.YUKT_CONFIG_DIR = path.join(ws, '.yukt-home');
    await fsp.writeFile(path.join(ws, 'note.txt'), 'hello from local server fixture', 'utf8');
    await fsp.mkdir(path.join(ws, '.yukt'), { recursive: true });
    await fsp.writeFile(
      path.join(ws, '.yukt', 'config.json'),
      JSON.stringify({
        providers: [
          {
            id: 'local-custom',
            name: 'Local Custom',
            type: 'openai-compatible',
            baseUrl: `http://127.0.0.1:${port}/v1`,
            apiKey: 'local-test-key',
            enabled: true,
          },
          {
            id: 'nvidia-local',
            name: 'NVIDIA Local',
            type: 'nvidia',
            baseUrl: `http://127.0.0.1:${port}/v1`,
            apiKey: 'nvapi-test-key',
            enabled: true,
          },
        ],
      }),
      'utf8',
    );

    let app: Awaited<ReturnType<typeof bootstrap>> | undefined;
    try {
      app = await bootstrap({
        directory: ws,
        mode: 'auto',
        provider: 'local-custom',
        model: 'custom-mock-model',
        trust: true,
      });
      expect(app.providerRegistry.get('local-custom')).toBeDefined();
      expect(app.providerRegistry.get('nvidia-local')).toBeDefined();

      const ctx = await app.createAgentContext('Read note.txt', new AbortController().signal, () => {});
      const supervisor = app.agents.get('supervisor')!;
      const result = await supervisor.execute(ctx);
      expect(result.status).toBe('completed');
      expect(result.output).toContain('Read via local mock HTTP server.');
      expect(result.toolCalls).toBe(1);
    } finally {
      app?.db?.close();
      if (prevConfigDirEnv === undefined) {
        delete process.env.YUKT_CONFIG_DIR;
      } else {
        process.env.YUKT_CONFIG_DIR = prevConfigDirEnv;
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      for (const dir of tempDirs) {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      }
    }
  });
});
