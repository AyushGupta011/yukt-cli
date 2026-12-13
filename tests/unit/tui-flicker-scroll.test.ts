import { createRequire } from 'module';
import * as path from 'path';
import { PassThrough } from 'stream';
import { pathToFileURL } from 'url';
import type ReactType from 'react';
import type { render as InkRender } from 'ink';
import { describe, expect, it } from 'vitest';
import { App, StatusBar, type AppController } from '../../packages/tui/src/index.js';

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
  return text.replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, '');
}

function createInkStreams(columns = 100, rows = 15) {
  const stdoutStream = new PassThrough();
  const stdinStream = new PassThrough();
  const writes: string[] = [];

  stdoutStream.on('data', (chunk: Buffer | string) => {
    writes.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
  });

  const stdout = Object.assign(stdoutStream, {
    columns,
    rows,
  }) as unknown as NodeJS.WriteStream;

  const stdin = Object.assign(stdinStream, {
    isTTY: true,
    setRawMode: () => stdin,
    ref: () => stdin,
    unref: () => stdin,
  }) as unknown as NodeJS.ReadStream;

  return { stdout, stdin, writes };
}

async function submitPromptText(stdin: NodeJS.ReadStream, text: string): Promise<void> {
  await new Promise((r) => setTimeout(r, 30));
  (stdin as unknown as PassThrough).write(text);
  await new Promise((r) => setTimeout(r, 30));
  (stdin as unknown as PassThrough).write('\r');
  await new Promise((r) => setTimeout(r, 40));
}

describe('TUI scrollback stability and anti-flicker rendering', () => {
  it('commits completed messages to <Static> scrollback once so live updates never clear terminal or re-emit history', async () => {
    const runStreams = createInkStreams(100, 24);
    let ctrl: AppController | null = null;
    const historyLines = Array.from({ length: 40 }, (_, idx) => `HISTORY_LINE_${idx + 1}`).join('\n');

    const appInstance = render(
      React.createElement(App, {
        initialState: {
          messages: [
            {
              id: 'm1',
              role: 'user',
              content: 'FIRST_UNIQUE_USER_MARKER',
            },
            {
              id: 'm2',
              role: 'assistant',
              content: historyLines,
            },
          ],
        },
        model: 'fake-model',
        mode: 'edit',
        workspaceName: 'repo',
        maxIterations: 40,
        onSubmitPrompt: (_prompt, controller) => {
          ctrl = controller;
        },
        onPermissionResponse: () => {},
      }),
      {
        stdin: runStreams.stdin,
        stdout: runStreams.stdout,
        stderr: runStreams.stdout,
        debug: false,
        patchConsole: false,
        exitOnCtrlC: false,
      },
    );

    await submitPromptText(runStreams.stdin, 'next step');
    expect(ctrl).not.toBeNull();

    ctrl!.setProcessing(true);
    ctrl!.addToolExecution({
      id: 't1',
      name: 'read_file',
      status: 'running',
      message: 'Reading package.json',
    });
    for (let i = 0; i < 10; i++) {
      ctrl!.appendStream(`chunk-${i} `);
    }

    await new Promise((r) => setTimeout(r, 140));
    ctrl!.clearStream();
    ctrl!.setProcessing(false);
    appInstance.unmount();

    const rawOutput = runStreams.writes.join('');
    const allOutput = stripAnsi(rawOutput);
    // Long 40-line history (> 24 rows) must be written into scrollback once without clearTerminal escapes
    expect(allOutput).toContain('HISTORY_LINE_1');
    expect(allOutput).toContain('HISTORY_LINE_40');
    expect(rawOutput).not.toContain('\u001b[2J');

    // Completed message must be emitted ONCE via <Static>, never re-emitted on tool/stream updates
    const markerOccurrences = allOutput.split('FIRST_UNIQUE_USER_MARKER').length - 1;
    expect(markerOccurrences).toBe(1);
  });

  it('batches rapid stream deltas, synchronizes spinners, and avoids wrapping StatusBar lines', async () => {
    const { stdout, stdin, writes } = createInkStreams(80, 24);
    let ctrl: AppController | null = null;

    const appInstance = render(
      React.createElement(App, {
        initialState: {
          messages: [{ id: 'seed', role: 'user', content: 'start' }],
        },
        model: 'very-long-provider-name/very-long-model-identifier-for-testing',
        mode: 'edit',
        workspaceName: 'extremely-long-workspace-folder-name-that-would-wrap',
        maxIterations: 40,
        onSubmitPrompt: (_prompt, controller) => {
          ctrl = controller;
        },
        onPermissionResponse: () => {},
      }),
      { stdin, stdout, stderr: stdout, debug: true, patchConsole: false, exitOnCtrlC: false },
    );

    await submitPromptText(stdin, 'go');
    expect(ctrl).not.toBeNull();

    ctrl!.setProcessing(true);
    for (let i = 0; i < 4; i++) {
      ctrl!.addToolExecution({
        id: `tool-${i}`,
        name: 'read_file',
        status: 'running',
        message: `Reading file ${i}`,
      });
    }
    await new Promise((r) => setTimeout(r, 50));

    const writesBeforeBurst = writes.length;
    for (let i = 0; i < 30; i++) {
      ctrl!.appendStream(`delta_${i} `);
    }
    await new Promise((r) => setTimeout(r, 150));
    const writesDuringBurst = writes.length - writesBeforeBurst;
    appInstance.unmount();

    // 30 rapid appendStream calls + 4 running spinners over ~150ms must coalesce into just a few redraws
    expect(writesDuringBurst).toBeLessThanOrEqual(5);

    // Also verify StatusBar alone at 80 columns never wraps any line >= 80 chars
    const sbStreams = createInkStreams(80, 24);
    const sbInstance = render(
      React.createElement(StatusBar, {
        model: 'nvidia/nemotron-3-ultra-550b-a55b-instruct-very-long-name',
        mode: 'edit',
        workspaceName: 'my-super-long-repository-workspace-name',
        tokenUsage: 123456,
        costUsd: 1.2345,
        contextTokens: 45000,
        maxContextTokens: 50000,
        elapsedTime: '12m 34s',
        toolCalls: 99,
        iterationsUsed: 18,
        iterationsLimit: 40,
        isProcessing: true,
      }),
      {
        stdin: sbStreams.stdin,
        stdout: sbStreams.stdout,
        stderr: sbStreams.stdout,
        debug: true,
        patchConsole: false,
        exitOnCtrlC: false,
      },
    );
    await new Promise((r) => setTimeout(r, 60));
    sbInstance.unmount();

    const lastFrame = stripAnsi(sbStreams.writes[sbStreams.writes.length - 1] ?? '');
    const sbLines = lastFrame.split(/\r?\n/).filter((l) => l.length > 0);
    // Border top + 1 content line = 2 lines, neither exceeding 79 chars
    expect(sbLines.length).toBeLessThanOrEqual(2);
    for (const line of sbLines) {
      expect(line.length).toBeLessThanOrEqual(79);
    }
  });
});
