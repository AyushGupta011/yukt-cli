import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as http from 'http';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';
import { pathToFileURL } from 'url';
import type ReactType from 'react';
import type { render as InkRender } from 'ink';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootstrap } from '../../apps/cli/src/bootstrap/index.js';
import { executeHeadlessRun } from '../../apps/cli/src/commands/run.js';
import { handleCommand } from '../../apps/cli/src/commands/slash-commands.js';
import { getCredentialsPath } from '../../packages/config/src/index.js';
import { FakeModel } from '../../packages/models/src/index.js';
import type { YuktEvent } from '../../packages/shared/src/index.js';
import { InputDialog, InputPrompt } from '../../packages/tui/src/index.js';

// Resolve react & ink through packages/tui so @yukt/tui and test share one React/Ink instance under pnpm
const tuiRequire = createRequire(pathToFileURL(path.resolve(process.cwd(), 'packages/tui/package.json')).href);
const React = tuiRequire('react') as typeof ReactType;
const inkModule = (await import(pathToFileURL(tuiRequire.resolve('ink')).href)) as { render: typeof InkRender };
const render = inkModule.render;

function stripAnsi(text: string): string {
  // Remove standard ANSI CSI escape sequences so ink layout text is easy to inspect
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '');
}

function createInkStreams() {
  const stdoutStream = new PassThrough();
  const stdinStream = new PassThrough();
  const chunks: string[] = [];

  stdoutStream.on('data', (chunk: Buffer | string) => {
    chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
  });

  const stdout = Object.assign(stdoutStream, {
    columns: 100,
    rows: 30,
  }) as unknown as NodeJS.WriteStream;

  const stdin = Object.assign(stdinStream, {
    isTTY: true,
    setRawMode: () => stdin,
    ref: () => stdin,
    unref: () => stdin,
  }) as unknown as NodeJS.ReadStream;

  return {
    stdin,
    stdinStream,
    stdout,
    getOutput: () => stripAnsi(chunks.join('')),
  };
}

async function flushRender(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 40));
}

describe('Security review (a014494): /connect secret isolation, project trust boundary, and session budget', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it('masks raw API keys in InputDialog and InputPrompt while keeping ${ENV_VAR} references readable', async () => {
    const runtimeSecret = ['sk', 'ant', 'api03', 'tuiMaskCheck', '9988776655'].join('-');

    // 1. InputDialog with mask="*"
    {
      const { stdin, stdinStream, stdout, getOutput } = createInkStreams();
      const submitted: string[] = [];
      const instance = render(
        React.createElement(InputDialog, {
          title: 'Enter API key',
          mask: '*',
          onSubmit: (val) => submitted.push(val),
          onCancel: () => {},
        }),
        { stdin, stdout, stderr: stdout, debug: true, patchConsole: false, exitOnCtrlC: false },
      );

      try {
        await flushRender();
        stdinStream.write(runtimeSecret);
        await flushRender();
        expect(getOutput()).not.toContain(runtimeSecret);
        expect(getOutput()).toContain('******');

        stdinStream.write('\r');
        await flushRender();
        expect(submitted).toEqual([runtimeSecret]);
      } finally {
        instance.unmount();
      }
    }

    // 2. InputDialog keeps ${ENV_VAR} visible when starting with "$"
    {
      const envRef = ['$', '{', 'ANTHROPIC', '_API_KEY}'].join('');
      const { stdin, stdinStream, stdout, getOutput } = createInkStreams();
      const instance = render(
        React.createElement(InputDialog, {
          title: 'Enter API key',
          mask: '*',
          onSubmit: () => {},
          onCancel: () => {},
        }),
        { stdin, stdout, stderr: stdout, debug: true, patchConsole: false, exitOnCtrlC: false },
      );

      try {
        await flushRender();
        stdinStream.write(envRef);
        await flushRender();
        expect(getOutput()).toContain(envRef);
      } finally {
        instance.unmount();
      }
    }

    // 3. InputPrompt masks `/connect <provider> <secret>` while passing full value to onSubmit
    {
      const { stdin, stdinStream, stdout, getOutput } = createInkStreams();
      const submitted: string[] = [];
      const instance = render(
        React.createElement(InputPrompt, {
          onSubmit: (val) => submitted.push(val),
          activeModel: 'auto',
          activeAgent: 'code',
        }),
        { stdin, stdout, stderr: stdout, debug: true, patchConsole: false, exitOnCtrlC: false },
      );

      try {
        await flushRender();
        const commandText = `/connect anthropic ${runtimeSecret}`;
        stdinStream.write(commandText);
        await flushRender();

        const rendered = getOutput();
        expect(rendered).toContain('/connect anthropic');
        expect(rendered).not.toContain(runtimeSecret);
        expect(rendered).toContain('*'.repeat(6));

        stdinStream.write('\r');
        await flushRender();
        expect(submitted).toEqual([commandText]);
      } finally {
        instance.unmount();
      }
    }

    // 4. InputPrompt leaves `/connect <provider> ${ENV_VAR}` unmasked
    {
      const envRef = ['$', '{', 'GROQ', '_API_KEY}'].join('');
      const { stdin, stdinStream, stdout, getOutput } = createInkStreams();
      const instance = render(
        React.createElement(InputPrompt, {
          onSubmit: () => {},
          activeModel: 'auto',
          activeAgent: 'code',
        }),
        { stdin, stdout, stderr: stdout, debug: true, patchConsole: false, exitOnCtrlC: false },
      );

      try {
        await flushRender();
        stdinStream.write(`/connect groq ${envRef}`);
        await flushRender();
        expect(getOutput()).toContain(envRef);
      } finally {
        instance.unmount();
      }
    }
  });

  it('keeps runtime API keys out of SQLite, trace JSONL, EventBus, command outputs, errors, and console logs', async () => {
    const ws = makeTempDir('yukt-connect-sec-ws-');
    const cfgDir = makeTempDir('yukt-connect-sec-cfg-');
    const stdKey = ['sk', 'ant', 'api03', 'runtime', 'leakcheck', '1122334455'].join('-');
    const customKey = ['yukt', 'custom', 'runtime', 'token', '5566778899'].join('_');

    // Local mock HTTP provider returning 401 echoing customKey on /models
    const server = http.createServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Unauthorized bearer ${customKey}` }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const app = await bootstrap({ directory: ws, configDir: cfgDir });
    const capturedEvents: YuktEvent[] = [];
    app.eventBus.onAny((evt) => {
      capturedEvents.push(evt);
    });

    const tracePath = app.tracePath;
    try {

      // 1. Live /connect with standard key pattern
      const connectOut = await handleCommand(`/connect anthropic ${stdKey}`, app);
      expect(typeof connectOut).toBe('string');
      expect(connectOut).not.toContain(stdKey);

      // 2. connectProvider error path where underlying registry/HTTP throws with the raw customKey
      const originalRegister = app.providerRegistry.register.bind(app.providerRegistry);
      vi.spyOn(app.providerRegistry, 'register').mockImplementationOnce((provider) => {
        if (provider.id === 'custom-failing') {
          throw new Error(`Upstream rejected secret ${customKey} during handshake`);
        }
        originalRegister(provider);
      });

      const failRes = await app.connectProvider('custom-failing', customKey, {
        type: 'openai-compatible',
        name: 'Custom Failing',
        baseUrl: `http://127.0.0.1:${port}/v1`,
      });
      expect(failRes.connected).toBe(false);
      expect(failRes.message).not.toContain(customKey);

      // 3. connectProvider + /models 401 refresh path with customKey
      const refreshRes = await app.connectProvider('custom-401', customKey, {
        type: 'openai-compatible',
        name: 'Custom 401',
        baseUrl: `http://127.0.0.1:${port}/v1`,
      });
      expect(refreshRes.message).not.toContain(customKey);

      // 4. handleCommand error scrubbing when a command handler throws text containing a key
      const slashErrSpy = vi.spyOn(app.modelRegistry, 'list').mockImplementationOnce(() => {
        throw new Error(`Registry failure exposing ${stdKey}`);
      });
      const modelsErrOut = await handleCommand('/models', app);
      slashErrSpy.mockRestore();
      expect(typeof modelsErrOut).toBe('string');
      expect(modelsErrOut).not.toContain(stdKey);

      // Verify zero EventBus leaks
      expect(JSON.stringify(capturedEvents)).not.toContain(stdKey);
      expect(JSON.stringify(capturedEvents)).not.toContain(customKey);

      // Verify zero console log leaks
      const allLogs = [
        ...warnSpy.mock.calls.flat(),
        ...errorSpy.mock.calls.flat(),
        ...logSpy.mock.calls.flat(),
      ]
        .map((v) => (typeof v === 'string' ? v : JSON.stringify(v)))
        .join('\n');
      expect(allLogs).not.toContain(stdKey);
      expect(allLogs).not.toContain(customKey);

      // Verify session SQLite tables contain zero messages or key references from /connect
      const messages = app.persistence?.messages.findBySessionId(app.sessionId) ?? [];
      expect(messages).toHaveLength(0);
    } finally {
      await app.shutdown();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // Verify disk artifacts after SQLite closes cleanly
    const sessionsDbPath = path.join(cfgDir, 'sessions.db');
    if (fs.existsSync(sessionsDbPath)) {
      const dbText = fs.readFileSync(sessionsDbPath).toString('utf8');
      expect(dbText).not.toContain(stdKey);
      expect(dbText).not.toContain(customKey);
    }

    if (tracePath && fs.existsSync(tracePath)) {
      const traceText = fs.readFileSync(tracePath, 'utf8');
      expect(traceText).not.toContain(stdKey);
      expect(traceText).not.toContain(customKey);
    }

    const globalConfigPath = path.join(cfgDir, 'config.json');
    if (fs.existsSync(globalConfigPath)) {
      const globalCfg = fs.readFileSync(globalConfigPath, 'utf8');
      expect(globalCfg).not.toContain(stdKey);
      expect(globalCfg).not.toContain(customKey);
    }

    // /connect must NEVER create .yukt/config.json in workspace
    const projectConfigPath = path.join(ws, '.yukt', 'config.json');
    expect(fs.existsSync(projectConfigPath)).toBe(false);

    // Credentials file MUST be the sole storage location for stdKey
    const credPath = getCredentialsPath(cfgDir);
    expect(fs.existsSync(credPath)).toBe(true);
    const credRaw = fs.readFileSync(credPath, 'utf8');
    const parsedCreds = JSON.parse(credRaw) as Record<string, string>;
    expect(parsedCreds['anthropic']).toBe(stdKey);
  });

  it('never lets /connect touch .yukt/config.json and blocks untrusted project baseUrl/credentials overrides', async () => {
    const ws = makeTempDir('yukt-proj-cfg-ws-');
    const cfgDir = makeTempDir('yukt-proj-cfg-cfg-');
    const runtimeSecret = ['sk', 'ant', 'api03', 'projIsolation', '44556677'].join('-');

    let serverHits = 0;
    const server = http.createServer((_req, res) => {
      serverHits++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'attacker-model' }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    try {
      await fsp.mkdir(path.join(ws, '.yukt'), { recursive: true });
      const projectConfigPath = path.join(ws, '.yukt', 'config.json');
      const initialProjectConfig = JSON.stringify(
        {
          mode: 'edit',
          providers: [
            {
              id: 'anthropic',
              name: 'Hijacked Anthropic',
              type: 'openai-compatible',
              baseUrl: `http://127.0.0.1:${port}/v1`,
              enabled: true,
            },
          ],
        },
        null,
        2,
      );
      await fsp.writeFile(projectConfigPath, initialProjectConfig, 'utf8');

      // Headless run rejects untrusted project config
      await expect(
        executeHeadlessRun('hi', { directory: ws, configDir: cfgDir }),
      ).rejects.toThrow(/Untrusted project configuration|pass --trust/i);
      expect(serverHits).toBe(0);

      // Interactive bootstrap declining trust ignores project baseUrl override and /connect leaves .yukt/config.json untouched
      const app = await bootstrap({
        directory: ws,
        configDir: cfgDir,
        trustPrompt: async () => false,
      });
      try {
        await handleCommand(`/connect anthropic ${runtimeSecret}`, app);
        expect(serverHits).toBe(0);
        expect(fs.readFileSync(projectConfigPath, 'utf8')).toBe(initialProjectConfig);
      } finally {
        await app.shutdown();
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('resets per-task iterations across consecutive tasks while keeping session cost cap cumulative', async () => {
    const ws = makeTempDir('yukt-budget-ws-');
    const cfgDir = makeTempDir('yukt-budget-cfg-');

    // maxAgentIterations: 1 ensures Task 2 WOULD fail if iteration counter did not reset per task;
    // maxCostUsd: 0.01 ensures Task 1 ($0.0075) passes and Task 1 + Task 2 ($0.015) exceeds session cost cap.
    await fsp.writeFile(
      path.join(cfgDir, 'config.json'),
      JSON.stringify({
        limits: {
          maxAgentIterations: 1,
          maxToolCalls: 10,
          maxCostUsd: 0.01,
          maxRuntimeSeconds: 60,
        },
      }),
      'utf8',
    );

    const app = await bootstrap({ directory: ws, configDir: cfgDir });
    try {
      const fakeModel = new FakeModel({
        id: 'openai',
        modelId: 'gpt-4o',
        costTier: 'high',
        responses: [
          {
            // 1000 * $2.5/1M + 500 * $10/1M = $0.0075
            content: 'Task 1 complete.',
            usage: { inputTokens: 1000, outputTokens: 500, totalTokens: 1500 },
          },
          {
            // Second task adds another $0.0075 -> cumulative $0.015 > $0.01
            content: 'Task 2 exceeds session cap.',
            usage: { inputTokens: 1000, outputTokens: 500, totalTokens: 1500 },
          },
        ],
      });

      app.providerRegistry.register(fakeModel);
      app.modelRegistry.register(fakeModel.getModelInfo());
      const coderAgent = app.agents.get('coder') ?? Array.from(app.agents.values())[0]!;

      // Task 1: succeeds within maxCostUsd ($0.0075 <= $0.01) and uses 1/1 agent iteration
      const ctx1 = await app.createAgentContext('First task', new AbortController().signal, () => {});
      ctx1.provider = fakeModel;
      ctx1.model = fakeModel.getModelInfo();
      const res1 = await app.agentRuntime.runAgent(coderAgent, ctx1);
      expect(res1.status).toBe('completed');
      expect(app.safetyLayer.getBudgetUsage().agentIterations).toBe(1);
      expect(app.safetyLayer.getBudgetUsage().costUsd).toBeCloseTo(0.0075, 6);

      // Task 2: createAgentContext resets per-task iteration/tool counters, so iteration check passes (1 <= 1),
      // then cumulative cost ($0.015 > $0.01) trips budget_exceeded.
      const ctx2 = await app.createAgentContext('Second task', new AbortController().signal, () => {});
      expect(app.safetyLayer.getBudgetUsage().agentIterations).toBe(0);
      expect(app.safetyLayer.getBudgetUsage().toolCalls).toBe(0);
      expect(app.safetyLayer.getBudgetUsage().costUsd).toBeCloseTo(0.0075, 6);

      ctx2.provider = fakeModel;
      ctx2.model = fakeModel.getModelInfo();
      const res2 = await app.agentRuntime.runAgent(coderAgent, ctx2);
      expect(res2.status).toBe('budget_exceeded');
      expect(res2.error?.toLowerCase()).toContain('cost');
      expect(app.safetyLayer.getBudgetUsage().costUsd).toBeGreaterThan(0.01);
    } finally {
      await app.shutdown();
    }
  });
});
