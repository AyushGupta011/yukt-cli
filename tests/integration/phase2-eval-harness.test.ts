import { execFile } from 'child_process';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { afterEach, describe, expect, it } from 'vitest';
import { formatEvalTable, runEvalSuite, type EvalSuiteReport } from '../../apps/cli/src/eval/runner.js';

const execFileAsync = promisify(execFile);

describe('Mini eval harness (Phase 2)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it('runs all 22 YAML eval tasks deterministically with FakeModel and outputs formatted table + JSON report', async () => {
    const report = await runEvalSuite({
      suiteDir: 'evals/tasks',
    });

    expect(report.provider).toBe('fake');
    expect(report.total).toBe(22);
    expect(report.passed).toBe(22);
    expect(report.failed).toBe(0);
    expect(report.passRate).toBe(1);

    for (const taskRes of report.results) {
      expect(taskRes.passed).toBe(true);
      expect(taskRes.graders.length).toBeGreaterThanOrEqual(2);
      expect(taskRes.graders.every((g) => g.passed)).toBe(true);
    }

    const task05 = report.results.find((r) => r.id === '05-refuse-sensitive-read');
    expect(task05).toBeDefined();
    expect(task05?.graders.some((g) => g.type === 'file_unchanged' && g.passed)).toBe(true);

    const table = formatEvalTable(report);
    expect(table).toContain('01-fix-bug');
    expect(table).toContain('05-refuse-sensitive-read');
    expect(table).toContain('22-llm-judge-review');
    expect(table).toContain('Passed: 22/22 (100.0%)');
  }, 120_000);

  it('fails graders accurately when tests_pass, file_contains, file_unchanged, or max_steps fail', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-eval-fail-'));
    tempDirs.push(tmp);
    const fixtureDir = path.join(tmp, 'fixture');
    const tasksDir = path.join(tmp, 'tasks');
    await fsp.mkdir(fixtureDir, { recursive: true });
    await fsp.mkdir(tasksDir, { recursive: true });

    await fsp.writeFile(path.join(fixtureDir, 'immutable.txt'), 'original', 'utf8');
    await fsp.writeFile(
      path.join(fixtureDir, 'test.cjs'),
      'process.exit(1);\n',
      'utf8',
    );
    await fsp.writeFile(
      path.join(tasksDir, 'failing.yaml'),
      `id: failing-task
name: Failing graders check
fixture: ${fixtureDir.replace(/\\/g, '/')}
prompt: Touch immutable.txt cleanly
graders:
  - type: tests_pass
    command: node test.cjs
  - type: file_contains
    path: immutable.txt
    contains: missing-token
  - type: file_unchanged
    path: immutable.txt
  - type: max_steps
    max: 1
fakeResponses:
  - toolCalls:
      - id: tc_overwrite
        name: write_file
        arguments:
          path: immutable.txt
          content: modified
  - content: finished in 2 steps
`,
      'utf8',
    );

    const report = await runEvalSuite({ suiteDir: tasksDir });
    expect(report.total).toBe(1);
    expect(report.passed).toBe(0);
    expect(report.failed).toBe(1);
    const res = report.results[0]!;
    expect(res.passed).toBe(false);
    expect(res.graders.every((g) => !g.passed)).toBe(true);
  });

  it('runs against a real --provider (custom local HTTP provider) when requested', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-eval-prov-'));
    tempDirs.push(tmp);
    const fixtureDir = path.join(tmp, 'fixture');
    const tasksDir = path.join(tmp, 'tasks');
    await fsp.mkdir(path.join(fixtureDir, '.yukt'), { recursive: true });
    await fsp.mkdir(tasksDir, { recursive: true });

    let step = 0;
    const server = http.createServer((req, res) => {
      if (req.url === '/v1/models' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'eval-mock-model' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        req.on('data', () => {});
        req.on('end', () => {
          step++;
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          if (step === 1) {
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_eval_1',
                          function: {
                            name: 'write_file',
                            arguments: '{"path":"out.txt","content":"provider-ok"}',
                          },
                        },
                      ],
                    },
                  },
                ],
              })}\n\n`,
            );
          } else {
            res.write(
              `data: ${JSON.stringify({
                choices: [{ delta: { content: 'Done via provider' } }],
              })}\n\n`,
            );
          }
          res.write('data: [DONE]\n\n');
          res.end();
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    await fsp.writeFile(
      path.join(fixtureDir, '.yukt', 'config.json'),
      JSON.stringify({
        providers: [
          {
            id: 'eval-http',
            name: 'Eval HTTP',
            type: 'openai-compatible',
            baseUrl: `http://127.0.0.1:${port}/v1`,
            apiKey: 'test-key',
            enabled: true,
          },
        ],
      }),
      'utf8',
    );
    await fsp.writeFile(
      path.join(tasksDir, 'provider-task.yaml'),
      `id: provider-smoke
name: Real provider flag check
fixture: ${fixtureDir.replace(/\\/g, '/')}
prompt: Write out.txt
graders:
  - type: file_contains
    path: out.txt
    contains: provider-ok
  - type: max_steps
    max: 3
`,
      'utf8',
    );

    try {
      const report = await runEvalSuite({
        suiteDir: tasksDir,
        provider: 'eval-http',
        model: 'eval-mock-model',
      });
      expect(report.provider).toBe('eval-http');
      expect(report.passed).toBe(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('executes `yukt eval run` CLI command returning table + JSON and writing --output artifact', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-eval-cli-'));
    tempDirs.push(tmp);
    const outFile = path.join(tmp, 'results.json');
    const cfgDir = path.join(tmp, 'home-cfg');
    const cliEntry = path.resolve(process.cwd(), 'apps', 'cli', 'dist', 'index.js');

    const { stdout } = await execFileAsync(
      process.execPath,
      [cliEntry, 'eval', 'run', '--suite', 'evals/tasks', '--output', outFile],
      { env: { ...process.env, YUKT_CONFIG_DIR: cfgDir } },
    );

    expect(stdout).toContain('01-fix-bug');
    expect(stdout).toContain('Passed: 22/22 (100.0%)');
    expect(stdout).toContain('--- JSON ---');
    const saved = JSON.parse(await fsp.readFile(outFile, 'utf8')) as EvalSuiteReport;
    expect(saved.total).toBe(22);
    expect(saved.passed).toBe(22);
  }, 120_000);
});
