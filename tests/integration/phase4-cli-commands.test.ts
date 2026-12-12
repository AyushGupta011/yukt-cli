import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addProviderConfig,
  listConfiguredProviders,
  removeProviderConfig,
} from '../../apps/cli/src/commands/provider.js';
import { runModelsCommand } from '../../apps/cli/src/commands/models.js';
import { listStoredSessions } from '../../apps/cli/src/commands/sessions.js';
import { computeStatsReport } from '../../apps/cli/src/commands/stats.js';
import { executeHeadlessRun, statusToExitCode } from '../../apps/cli/src/commands/run.js';
import { handleCommand } from '../../apps/cli/src/commands/slash-commands.js';
import { bootstrap } from '../../apps/cli/src/bootstrap/index.js';
import { getCredentialsPath } from '../../packages/config/src/index.js';
import { SessionPersistence } from '../../packages/core/src/index.js';
import { Database } from '../../packages/storage/src/index.js';

const execFileAsync = promisify(execFile);

async function startMockOpenAIServer(): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  let callCount = 0;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);

    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'mock-coder' }] }));
      return;
    }

    if (req.url === '/v1/chat/completions') {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const hasToolResult = bodyStr.includes('"role":"tool"') || bodyStr.includes('"role": "tool"');
      callCount += 1;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
      });
      if (!hasToolResult) {
        const chunk1 = JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: `call_write_${callCount}`,
                    function: {
                      name: 'write_file',
                      arguments: JSON.stringify({ path: 'out.txt', content: 'headless ok\n' }),
                    },
                  },
                ],
              },
            },
          ],
        });
        res.write(`data: ${chunk1}\n\n`);
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: {}, finish_reason: 'tool_calls' }],
            usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 },
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: 'Created out.txt cleanly.' } }],
        })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
        })}\n\n`,
      );
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('Phase 4: CLI provider, sessions, stats, models, and headless run --json', () => {
  const tempDirs: string[] = [];
  const servers: Array<{ close: () => Promise<void> }> = [];
  const savedEnv: Record<string, string | undefined> = {};

  const makeTempDir = (prefix: string): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    for (const s of servers.splice(0)) {
      await s.close();
    }
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('supports yukt provider add/list/remove with ${ENV_VAR} preference and plaintext warning without printing keys', async () => {
    const configDir = makeTempDir('yukt-prov-cfg-');
    savedEnv.MY_COMPAT_KEY = process.env.MY_COMPAT_KEY;
    process.env.MY_COMPAT_KEY = 'secret-resolved-at-runtime-value';

    const mock = await startMockOpenAIServer();
    servers.push(mock);

    // 1. Env var reference (preferred, no plaintext warning)
    const addEnv = await addProviderConfig({
      id: 'local-compat',
      name: 'Local Compat',
      type: 'openai-compatible',
      baseUrl: mock.baseUrl,
      apiKeyEnv: 'MY_COMPAT_KEY',
      configDir,
    });
    expect(addEnv.warning).toBeUndefined();
    const rawCreds = fs.readFileSync(getCredentialsPath(configDir), 'utf8');
    expect(rawCreds).toContain('${MY_COMPAT_KEY}');
    expect(rawCreds).not.toContain('secret-resolved-at-runtime-value');

    // 2. Literal key stores plaintext with clear warning and never prints secret in listConfiguredProviders
    const addPlain = await addProviderConfig({
      id: 'plain-test',
      type: 'openai-compatible',
      baseUrl: mock.baseUrl,
      apiKey: 'literal-secret-99999',
      configDir,
    });
    expect(addPlain.warning).toContain('plaintext');
    expect(addPlain.warning).toContain('0600');

    const rows = await listConfiguredProviders(configDir);
    const rendered = JSON.stringify(rows);
    expect(rendered).not.toContain('literal-secret-99999');
    expect(rendered).not.toContain('secret-resolved-at-runtime-value');
    expect(rows.some((r) => r.id === 'local-compat')).toBe(true);

    // Bootstrap resolves ${MY_COMPAT_KEY} into custom provider
    const app = await bootstrap({ configDir });
    expect(app.providerRegistry.get('local-compat')).toBeDefined();
    app.db?.close();

    // Remove cleans config + credentials
    const removed = await removeProviderConfig('plain-test', configDir);
    expect(removed).toEqual({ removedConfig: true, removedCredential: true });
    const rowsAfter = await listConfiguredProviders(configDir);
    expect(rowsAfter.some((r) => r.id === 'plain-test')).toBe(false);
  });

  it('computes real sessions list and aggregate stats (tokens, cost, tool error rate, avg steps, per-provider)', () => {
    const configDir = makeTempDir('yukt-stats-cfg-');
    const db = new Database(path.join(configDir, 'sessions.db'));
    db.initialize();

    try {
      const p = new SessionPersistence(db);
      p.ensureSession({ sessionId: 's1', workspace: '/repo/a', model: 'gpt-4o-mini', status: 'completed' });
      p.checkpointMessages('s1', [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'ok' },
      ]);
      p.startRun({ runId: 'r1', sessionId: 's1', agentId: 'sup', agentName: 'Supervisor', input: 'hi' });
      p.finishRun({
        runId: 'r1',
        sessionId: 's1',
        status: 'completed',
        tokensInput: 100,
        tokensOutput: 50,
        steps: 3,
        costUsd: 0.002,
        durationMs: 200,
        sessionStatus: 'completed',
      });
      p.recordModelUsage({
        sessionId: 's1',
        provider: 'openai',
        model: 'gpt-4o-mini',
        tokens: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
        costUsd: 0.002,
        costKnown: true,
        latencyMs: 120,
      });
      p.recordModelUsage({
        sessionId: 's1',
        provider: 'ollama',
        model: 'llama3.2',
        tokens: { inputTokens: 200, outputTokens: 100, totalTokens: 300 },
        costUsd: 0,
        costKnown: true,
        latencyMs: 40,
      });
      p.recordToolCall({
        toolCall: { id: 't1', name: 'read_file', arguments: {} },
        sessionId: 's1',
        agentRunId: 'r1',
        output: 'ok',
        success: true,
        durationMs: 10,
      });
      p.recordToolCall({
        toolCall: { id: 't2', name: 'edit_file', arguments: {} },
        sessionId: 's1',
        agentRunId: 'r1',
        output: 'err',
        success: false,
        durationMs: 12,
      });

      const sessions = listStoredSessions(10, configDir);
      expect(sessions).toHaveLength(1);
      expect(sessions[0]?.messageCount).toBe(2);

      const stats = computeStatsReport(configDir);
      expect(stats.sessions).toBe(1);
      expect(stats.tokens).toEqual({ input: 300, output: 150, total: 450 });
      expect(stats.costUsd).toBeCloseTo(0.002, 6);
      expect(stats.toolCalls).toEqual({ total: 2, failed: 1, errorRate: 0.5 });
      expect(stats.avgSteps).toBe(3);
      expect(stats.byProvider).toHaveLength(2);
    } finally {
      db.close();
    }
  });

  it('executes `yukt run "<task>" --json` headlessly with structured output and proper exit codes (0, 1, 2)', async () => {
    const configDir = makeTempDir('yukt-run-cfg-');
    const workspaceDir = makeTempDir('yukt-run-ws-');
    const mock = await startMockOpenAIServer();
    servers.push(mock);

    await addProviderConfig({
      id: 'mock-http',
      type: 'openai-compatible',
      baseUrl: mock.baseUrl,
      apiKey: 'mock-key',
      configDir,
    });

    // 1. Successful headless run -> exit code 0 + valid trace & changed file
    const okRun = await executeHeadlessRun('Write out.txt', {
      directory: workspaceDir,
      configDir,
      provider: 'mock-http',
      model: 'mock-coder',
      yes: true,
      json: true,
    });
    expect(okRun.exitCode).toBe(0);
    expect(okRun.result.status).toBe('completed');
    expect(okRun.result.finalMessage).toContain('Created out.txt');
    expect(okRun.result.steps).toBe(2);
    expect(okRun.result.tokens.totalTokens).toBe(290);
    expect(okRun.result.changedFiles).toContain('out.txt');
    expect(fs.existsSync(okRun.result.tracePath)).toBe(true);
    expect(fs.readFileSync(path.join(workspaceDir, 'out.txt'), 'utf8')).toBe('headless ok\n');

    // 2. Budget exhaustion via --max-steps 1 -> exit code 2
    const budgetRun = await executeHeadlessRun('Write out.txt again', {
      directory: workspaceDir,
      configDir,
      provider: 'mock-http',
      model: 'mock-coder',
      maxSteps: 1,
      yes: true,
      json: true,
    });
    expect(budgetRun.exitCode).toBe(2);
    expect(budgetRun.result.status).toBe('budget_exceeded');

    // 3. No provider available -> exit code 1
    const emptyCfg = makeTempDir('yukt-empty-cfg-');
    const failedRun = await executeHeadlessRun('Fail gracefully', {
      directory: workspaceDir,
      configDir: emptyCfg,
      provider: 'nonexistent-provider',
      json: true,
    });
    expect(failedRun.exitCode).toBe(1);
    expect(failedRun.result.status).toBe('failed');

    // 3. Real CLI invocation `node apps/cli/dist/index.js stats --json`
    const cliEntry = path.resolve(process.cwd(), 'apps/cli/dist/index.js');
    const { stdout } = await execFileAsync(process.execPath, [cliEntry, 'stats', '--json'], {
      env: { ...process.env, YUKT_CONFIG_DIR: configDir },
    });
    const parsedStats = JSON.parse(stdout) as { sessions: number; tokens: { total: number } };
    expect(parsedStats.sessions).toBe(2);
    expect(parsedStats.tokens.total).toBeGreaterThanOrEqual(290);

    // 4. `yukt models --json` & exit code 130 mapping & slash commands (/sessions, /diff, /undo)
    const { stdout: modelsOut } = await execFileAsync(
      process.execPath,
      [cliEntry, 'models', '--json'],
      { env: { ...process.env, YUKT_CONFIG_DIR: configDir } },
    );
    const listedModels = JSON.parse(modelsOut) as Array<{ id: string; provider: string }>;
    expect(listedModels.some((m) => m.provider === 'mock-http' && m.id === 'mock-coder')).toBe(true);
    expect(statusToExitCode('cancelled')).toBe(130);

    // Ensure runModelsCommand itself executes cleanly in-process
    await runModelsCommand({ configDir, provider: 'mock-http', json: true });

    // Slash commands against real SQLite + workspace snapshot
    const resumedApp = await bootstrap({
      configDir,
      directory: workspaceDir,
      resume: okRun.result.sessionId,
      mode: 'auto',
    });
    try {
      const sessionsText = await handleCommand('/sessions', resumedApp);
      expect(sessionsText).toContain(okRun.result.sessionId);
      const undoText = await handleCommand('/undo', resumedApp);
      expect(undoText?.toLowerCase()).toContain('restored');
      expect(fs.existsSync(path.join(workspaceDir, 'out.txt'))).toBe(false);
    } finally {
      resumedApp.db?.close();
    }
  });
});
