import * as fs from 'fs';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';
import { pathToFileURL } from 'url';
import type ReactType from 'react';
import type { render as InkRender } from 'ink';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrap } from '../../apps/cli/src/bootstrap/index.js';
import { handleCommand } from '../../apps/cli/src/commands/slash-commands.js';
import { StatusBar } from '../../packages/tui/src/index.js';
import { createTestRuntime, TestRuntime } from '../helpers/test-runtime.js';

const tuiRequire = createRequire(
  pathToFileURL(path.resolve(process.cwd(), 'packages/tui/package.json')).href,
);
const React = tuiRequire('react') as typeof ReactType;
const inkModule = (await import(pathToFileURL(tuiRequire.resolve('ink')).href)) as {
  render: typeof InkRender;
};
const render = inkModule.render;

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '');
}

describe('Budget defaults (40/25), --max-steps, user-only limits, StatusBar & /budget', () => {
  const tempDirs: string[] = [];
  let harness: TestRuntime | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  function makeTempPair() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-budget-cfg-'));
    tempDirs.push(tmp);
    const configDir = path.join(tmp, 'config');
    const workspaceDir = path.join(tmp, 'ws');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });
    return { tmp, configDir, workspaceDir };
  }

  it('allows a 4-step task to pass at default limits', async () => {
    harness = createTestRuntime({
      workspaceFiles: {
        'a.txt': 'alpha',
        'b.txt': 'beta',
        'c.txt': 'gamma',
      },
      fakeModel: {
        responses: [
          { toolCalls: [{ id: 's1', name: 'read_file', arguments: { path: 'a.txt' } }] },
          { toolCalls: [{ id: 's2', name: 'read_file', arguments: { path: 'b.txt' } }] },
          { toolCalls: [{ id: 's3', name: 'read_file', arguments: { path: 'c.txt' } }] },
          { content: 'All three files inspected across 4 iterations.' },
        ],
      },
    });

    const result = await harness.run('Which project is this? Inspect a, b, and c.');

    expect(result.status).toBe('completed');
    expect(result.steps).toBe(4);
    expect(result.output).toContain('All three files inspected');
  });

  it('defaults to 40 iterations interactive and 25 headless, with --max-steps overriding both', async () => {
    const { configDir, workspaceDir } = makeTempPair();

    const interactiveApp = await bootstrap({ directory: workspaceDir, configDir });
    try {
      expect(interactiveApp.safetyLayer.getBudgetLimits().maxAgentIterations).toBe(40);
    } finally {
      await interactiveApp.shutdown();
    }

    const headlessApp = await bootstrap({ directory: workspaceDir, configDir, headless: true });
    try {
      expect(headlessApp.safetyLayer.getBudgetLimits().maxAgentIterations).toBe(25);
    } finally {
      await headlessApp.shutdown();
    }

    const overrideInteractive = await bootstrap({ directory: workspaceDir, configDir, maxSteps: 12 });
    try {
      expect(overrideInteractive.safetyLayer.getBudgetLimits().maxAgentIterations).toBe(12);
    } finally {
      await overrideInteractive.shutdown();
    }

    const overrideHeadless = await bootstrap({
      directory: workspaceDir,
      configDir,
      headless: true,
      maxSteps: 15,
    });
    try {
      expect(overrideHeadless.safetyLayer.getBudgetLimits().maxAgentIterations).toBe(15);
    } finally {
      await overrideHeadless.shutdown();
    }
  });

  it('reads limits.maxAgentIterations from user config only and ignores project config overrides (even when trusted)', async () => {
    const { configDir, workspaceDir } = makeTempPair();
    fs.writeFileSync(
      path.join(configDir, 'config.json'),
      JSON.stringify({ limits: { maxAgentIterations: 33 } }),
      'utf8',
    );
    fs.mkdirSync(path.join(workspaceDir, '.yukt'), { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, '.yukt', 'config.json'),
      JSON.stringify({ limits: { maxAgentIterations: 500, maxToolCalls: 250 } }),
      'utf8',
    );

    const untrustedApp = await bootstrap({ directory: workspaceDir, configDir, trust: false });
    try {
      expect(untrustedApp.safetyLayer.getBudgetLimits().maxAgentIterations).toBe(33);
    } finally {
      await untrustedApp.shutdown();
    }

    const trustedApp = await bootstrap({ directory: workspaceDir, configDir, trust: true });
    try {
      expect(trustedApp.safetyLayer.getBudgetLimits().maxAgentIterations).toBe(33);
    } finally {
      await trustedApp.shutdown();
    }
  });

  it('prints effective budget limits and source ("default", "user config", "--max-steps") in /budget slash command', async () => {
    const { configDir, workspaceDir } = makeTempPair();

    // 1. Default source (40 interactive / 25 headless)
    const defaultApp = await bootstrap({ directory: workspaceDir, configDir });
    try {
      const output = await handleCommand('/budget', defaultApp);
      expect(output).toContain('0/40');
      expect(output).toContain('0/100');
      expect(output).toContain('source: default');
      expect(output?.toLowerCase()).toContain('iterations');
    } finally {
      await defaultApp.shutdown();
    }

    // 2. User config source
    fs.writeFileSync(
      path.join(configDir, 'config.json'),
      JSON.stringify({ configVersion: 1, limits: { maxAgentIterations: 33 } }),
      'utf8',
    );
    const userCfgApp = await bootstrap({ directory: workspaceDir, configDir });
    try {
      const output = await handleCommand('/budget', userCfgApp);
      expect(output).toContain('0/33');
      expect(output).toContain('source: user config');
    } finally {
      await userCfgApp.shutdown();
    }

    // 3. --max-steps overrides user config
    const flagApp = await bootstrap({ directory: workspaceDir, configDir, maxSteps: 12 });
    try {
      const output = await handleCommand('/budget', flagApp);
      expect(output).toContain('0/12');
      expect(output).toContain('source: --max-steps');
    } finally {
      await flagApp.shutdown();
    }
  });

  it('renders effective iteration limit in StatusBar', async () => {
    const stdoutStream = new PassThrough();
    const stdinStream = new PassThrough();
    const chunks: string[] = [];
    stdoutStream.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    });

    const stdout = Object.assign(stdoutStream, { columns: 120, rows: 24 }) as unknown as NodeJS.WriteStream;
    const stdin = Object.assign(stdinStream, {
      isTTY: true,
      setRawMode: () => stdin,
      ref: () => stdin,
      unref: () => stdin,
    }) as unknown as NodeJS.ReadStream;

    const instance = render(
      React.createElement(StatusBar, {
        model: 'fake-model',
        mode: 'edit',
        workspaceName: 'repo',
        tokenUsage: 120,
        elapsedTime: '0m 5s',
        toolCalls: 2,
        iterationsUsed: 3,
        iterationsLimit: 40,
      }),
      { stdin, stdout, stderr: stdout, debug: true, patchConsole: false, exitOnCtrlC: false },
    );

    await new Promise((r) => setTimeout(r, 40));
    const rendered = stripAnsi(chunks.join(''));
    instance.unmount();

    expect(rendered).toContain('iter 3/40');
  });
});
