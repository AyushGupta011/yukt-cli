import { execFile } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { afterEach, describe, expect, it } from 'vitest';
import { addProviderConfig } from '../../apps/cli/src/commands/provider.js';
import { executeHeadlessRun } from '../../apps/cli/src/commands/run.js';

const execFileAsync = promisify(execFile);

describe('Headless mode budget_exceeded JSON contract and resume', () => {
  const tempDirs: string[] = [];
  const servers: http.Server[] = [];

  afterEach(async () => {
    for (const s of servers.splice(0)) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  async function startScriptedOpenAIServer() {
    let callIdx = 0;
    const server = http.createServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'mock-coder' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        let body = '';
        req.on('data', (c) => {
          body += c.toString();
        });
        req.on('end', () => {
          void body;
          callIdx += 1;
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
          });
          if (callIdx <= 3) {
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: `call_${callIdx}`,
                          function: {
                            name: 'read_file',
                            arguments: JSON.stringify({ path: 'readme.txt' }),
                          },
                        },
                      ],
                    },
                  },
                ],
              })}\n\n`,
            );
            res.write(
              `data: ${JSON.stringify({
                choices: [{ delta: {}, finish_reason: 'tool_calls' }],
                usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
              })}\n\n`,
            );
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: { content: 'Completed headless task after resume.' } }],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: {}, finish_reason: 'stop' }],
              usage: { prompt_tokens: 25, completion_tokens: 10, total_tokens: 35 },
            })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    servers.push(server);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    return { baseUrl: `http://127.0.0.1:${port}/v1`, getCallCount: () => callIdx };
  }

  it('returns exit 2 with {status:"budget_exceeded", reason:"iterations", used, limit, resumeSessionId} and resumes cleanly', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-headless-budget-'));
    tempDirs.push(tmp);
    const configDir = path.join(tmp, 'config');
    const workspaceDir = path.join(tmp, 'ws');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'readme.txt'), 'headless fixture\n', 'utf8');

    const server = await startScriptedOpenAIServer();
    await addProviderConfig({
      id: 'mock-http',
      type: 'openai-compatible',
      baseUrl: server.baseUrl,
      apiKey: 'mock-key',
      configDir,
    });

    const cliEntry = path.resolve(process.cwd(), 'apps/cli/dist/index.js');
    let cliExitCode = 0;
    let cliStdout: string;
    try {
      const res = await execFileAsync(
        process.execPath,
        [
          cliEntry,
          'run',
          'Inspect readme repeatedly',
          '--directory',
          workspaceDir,
          '--provider',
          'mock-http',
          '--model',
          'mock-coder',
          '--max-steps',
          '2',
          '--yes',
          '--json',
        ],
        { env: { ...process.env, YUKT_CONFIG_DIR: configDir } },
      );
      cliStdout = res.stdout;
    } catch (err: unknown) {
      const e = err as { code?: number; stdout?: string };
      cliExitCode = e.code ?? 1;
      cliStdout = e.stdout ?? '';
    }

    const jsonOut = JSON.parse(cliStdout) as Record<string, unknown>;
    expect({ cliExitCode, ...jsonOut }).toMatchObject({
      cliExitCode: 2,
      status: 'budget_exceeded',
      reason: 'iterations',
      used: 2,
      limit: 2,
    });
    expect(typeof jsonOut.resumeSessionId).toBe('string');
    expect((jsonOut.resumeSessionId as string).length).toBeGreaterThan(0);

    // Resume headless run using resumeSessionId -> completes cleanly
    const resumed = await executeHeadlessRun('Continue after limit', {
      directory: workspaceDir,
      configDir,
      provider: 'mock-http',
      model: 'mock-coder',
      resume: jsonOut.resumeSessionId as string,
      maxSteps: 10,
      yes: true,
      json: true,
    });
    expect(resumed.exitCode).toBe(0);
    expect(resumed.result.status).toBe('completed');
    expect(resumed.result.finalMessage).toContain('Completed headless task after resume');
  });
});
