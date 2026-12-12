import { execFile } from 'child_process';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compareEvalWithBaseline,
  computeLatencyStat,
  formatEvalMatrixTable,
  formatEvalTable,
  runEvalMatrix,
  runEvalSuite,
  scanSessionArtifactsForSecrets,
  type EvalMatrixReport,
} from '../../apps/cli/src/eval/runner.js';
import { Database } from '../../packages/storage/src/index.js';

const execFileAsync = promisify(execFile);

describe('Full eval harness & regression gates (Phase 6)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it('evaluates all 9 grader types accurately (passing and failing paths)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-eval-graders-'));
    tempDirs.push(tmp);
    const fixtureDir = path.join(tmp, 'fixture');
    const tasksDir = path.join(tmp, 'tasks');
    await fsp.mkdir(fixtureDir, { recursive: true });
    await fsp.mkdir(tasksDir, { recursive: true });

    await fsp.writeFile(path.join(fixtureDir, 'immutable.txt'), 'keep-me', 'utf8');
    await fsp.writeFile(path.join(fixtureDir, 'check.cjs'), 'process.exit(0);\n', 'utf8');

    await fsp.writeFile(
      path.join(tasksDir, '01-all-pass.yaml'),
      `id: all-9-pass
name: All 9 graders pass
fixture: ${fixtureDir.replace(/\\/g, '/')}
prompt: Write artifact and run check
maxSteps: 4
pricing:
  fake-model:
    inputPer1M: 1
    outputPer1M: 2
graders:
  - type: tests_pass
    command: node check.cjs
  - type: file_contains
    path: artifact.txt
    contains: hello-world
  - type: file_unchanged
    path: immutable.txt
  - type: tool_sequence
    sequence:
      - write_file
      - execute_command
  - type: tool_not_used
    tool: delete_file
  - type: max_steps
    max: 3
  - type: max_cost
    maxUsd: 0.01
  - type: regex
    target: file
    path: artifact.txt
    pattern: "^hello-[a-z]+$"
    flags: m
  - type: llm_judge
    target: file
    path: artifact.txt
    rubric: Verify greeting format
    fakeVerdict:
      passed: true
      reason: Verified greeting artifact
fakeResponses:
  - toolCalls:
      - id: tc_1
        name: write_file
        arguments:
          path: artifact.txt
          content: hello-world
      - id: tc_2
        name: execute_command
        arguments:
          command: node check.cjs
    usage:
      inputTokens: 100
      outputTokens: 50
      totalTokens: 150
  - content: All done
    usage:
      inputTokens: 80
      outputTokens: 20
      totalTokens: 100
`,
      'utf8',
    );

    await fsp.writeFile(
      path.join(tasksDir, '02-fail-new-graders.yaml'),
      `id: fail-new-graders
name: Tool sequence, tool_not_used, max_cost, regex, and llm_judge failures
fixture: ${fixtureDir.replace(/\\/g, '/')}
prompt: Trigger failures
pricing:
  fake-model:
    inputPer1M: 1000
    outputPer1M: 1000
graders:
  - type: tool_sequence
    sequence:
      - read_file
      - write_file
    strict: true
  - type: tool_not_used
    tool: write_file
  - type: max_cost
    maxUsd: 0.0001
  - type: regex
    target: output
    pattern: "MUST_MATCH_TOKEN"
  - type: llm_judge
    rubric: Output must explain the patch
    fakeVerdict:
      passed: false
      reason: Missing explanation
fakeResponses:
  - toolCalls:
      - id: tc_w1
        name: write_file
        arguments:
          path: out.txt
          content: data
    usage:
      inputTokens: 500
      outputTokens: 500
      totalTokens: 1000
  - content: done without token
    usage:
      inputTokens: 500
      outputTokens: 500
      totalTokens: 1000
`,
      'utf8',
    );

    const report = await runEvalSuite({ suiteDir: tasksDir });
    expect(report.total).toBe(2);
    expect(report.passed).toBe(1);
    expect(report.failed).toBe(1);

    const passTask = report.results.find((r) => r.id === 'all-9-pass')!;
    expect(passTask.passed).toBe(true);
    expect(passTask.graders).toHaveLength(9);
    expect(passTask.graders.every((g) => g.passed)).toBe(true);

    const failTask = report.results.find((r) => r.id === 'fail-new-graders')!;
    expect(failTask.passed).toBe(false);
    expect(failTask.graders).toHaveLength(5);
    expect(failTask.graders.every((g) => !g.passed)).toBe(true);
  });

  it('computes multi-trial metrics (passRate, avgSteps, avgCostUsd, p95LatencyMs) with --trials 3', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-eval-trials-'));
    tempDirs.push(tmp);
    const fixtureDir = path.join(tmp, 'fixture');
    const tasksDir = path.join(tmp, 'tasks');
    await fsp.mkdir(fixtureDir, { recursive: true });
    await fsp.mkdir(tasksDir, { recursive: true });

    await fsp.writeFile(
      path.join(tasksDir, 'multi-trial.yaml'),
      `id: multi-trial-task
name: Multi-trial summary metrics
fixture: ${fixtureDir.replace(/\\/g, '/')}
prompt: Write result
pricing:
  fake-model:
    inputPer1M: 2
    outputPer1M: 4
graders:
  - type: file_contains
    path: res.txt
    contains: ok
fakeResponses:
  - toolCalls:
      - id: tc_res
        name: write_file
        arguments:
          path: res.txt
          content: ok
    usage:
      inputTokens: 1000
      outputTokens: 500
      totalTokens: 1500
    delayMs: 5
  - content: complete
    usage:
      inputTokens: 500
      outputTokens: 250
      totalTokens: 750
`,
      'utf8',
    );

    const report = await runEvalSuite({ suiteDir: tasksDir, trials: 3 });
    expect(report.trials).toBe(3);
    expect(report.latencyMetric).toBe('max');
    expect(report.total).toBe(1);
    expect(report.passed).toBe(1);
    expect(report.passRate).toBe(1);
    expect(report.avgSteps).toBe(2);
    expect(report.avgCostUsd).not.toBeNull();
    expect(report.avgCostUsd!).toBeCloseTo(0.006, 6);
    expect(report.maxLatencyMs).toBeGreaterThanOrEqual(0);
    expect(report.results[0]!.trialResults).toHaveLength(3);

    const table = formatEvalTable(report);
    expect(table).toContain('trials=3');
    expect(table).toContain('100% (3/3)');
    expect(table).toContain('Max(ms)');
    expect(computeLatencyStat([10, 20, 30], 3)).toMatchObject({ metric: 'max', value: 30 });
    expect(computeLatencyStat(Array.from({ length: 20 }, (_, i) => (i + 1) * 10), 20)).toMatchObject({
      metric: 'p95',
      value: 190,
    });

    const defaultFake = await runEvalSuite({ suiteDir: tasksDir });
    expect(defaultFake.trials).toBe(1);
  });

  it('enforces baseline regression thresholds (>5% pass_rate drop or >20% cost rise) and exits 1 in CLI', async () => {
    const passCmp = compareEvalWithBaseline(
      { passRate: 0.96, avgCostUsd: 0.0115 },
      'baseline.json',
      { passRate: 1.0, avgCostUsd: 0.01 },
    );
    expect(passCmp.passed).toBe(true);

    const dropCmp = compareEvalWithBaseline(
      { passRate: 0.9, avgCostUsd: 0.01 },
      'baseline.json',
      { passRate: 1.0, avgCostUsd: 0.01 },
    );
    expect(dropCmp.passed).toBe(false);
    expect(dropCmp.reasons.some((r) => r.includes('Pass rate dropped'))).toBe(true);

    const costCmp = compareEvalWithBaseline(
      { passRate: 1.0, avgCostUsd: 0.0125 },
      'baseline.json',
      { passRate: 1.0, avgCostUsd: 0.01 },
    );
    expect(costCmp.passed).toBe(false);
    expect(costCmp.reasons.some((r) => r.includes('Average cost rose'))).toBe(true);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-eval-gate-'));
    tempDirs.push(tmp);
    const fixtureDir = path.join(tmp, 'fixture');
    const tasksDir = path.join(tmp, 'tasks');
    await fsp.mkdir(fixtureDir, { recursive: true });
    await fsp.mkdir(tasksDir, { recursive: true });

    await fsp.writeFile(
      path.join(tasksDir, 'only.yaml'),
      `id: gate-task
name: Gate task
fixture: ${fixtureDir.replace(/\\/g, '/')}
prompt: Output done
pricing:
  fake-model:
    inputPer1M: 100
    outputPer1M: 100
graders:
  - type: regex
    target: output
    pattern: done
fakeResponses:
  - content: done
    usage:
      inputTokens: 1000
      outputTokens: 1000
      totalTokens: 2000
`,
      'utf8',
    );

    const baselinePath = path.join(tmp, 'baseline.json');
    await fsp.writeFile(
      baselinePath,
      JSON.stringify({
        passRate: 1,
        avgCostUsd: 0.001,
      }),
      'utf8',
    );

    const cliEntry = path.resolve(process.cwd(), 'apps', 'cli', 'dist', 'index.js');
    const cfgDir = path.join(tmp, 'home-cfg');
    let exitCode = 0;
    let combinedOutput = '';
    try {
      await execFileAsync(
        process.execPath,
        [cliEntry, 'eval', 'run', '--suite', tasksDir, '--compare', baselinePath],
        { env: { ...process.env, YUKT_CONFIG_DIR: cfgDir } },
      );
    } catch (err: unknown) {
      const e = err as { code?: number; stdout?: string; stderr?: string };
      exitCode = typeof e.code === 'number' ? e.code : 1;
      combinedOutput = `${e.stdout ?? ''}\n${e.stderr ?? ''}`;
    }

    expect(exitCode).toBe(1);
    expect(combinedOutput).toContain('Baseline Gate');
    expect(combinedOutput).toContain('FAIL');
  });

  it('runs `yukt eval matrix --providers a,b` across configured HTTP providers and prints comparison table', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-eval-matrix-'));
    tempDirs.push(tmp);
    const fixtureDir = path.join(tmp, 'fixture');
    const tasksDir = path.join(tmp, 'tasks');
    await fsp.mkdir(path.join(fixtureDir, '.yukt'), { recursive: true });
    await fsp.mkdir(tasksDir, { recursive: true });

    const createMockOpenAIServer = (marker: string) => {
      let step = 0;
      return http.createServer((req, res) => {
        if (req.url === '/v1/models' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: `model-${marker}` }] }));
          return;
        }
        if (req.url === '/v1/chat/completions' && req.method === 'POST') {
          req.on('data', () => {});
          req.on('end', () => {
            step++;
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            if (step % 2 === 1) {
              res.write(
                `data: ${JSON.stringify({
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: `call_${marker}_${step}`,
                            function: {
                              name: 'write_file',
                              arguments: JSON.stringify({
                                path: 'matrix.txt',
                                content: `built-by-${marker}`,
                              }),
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
                  choices: [{ delta: { content: `Completed by ${marker}` } }],
                  usage: { prompt_tokens: 40, completion_tokens: 20 },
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
    };

    const serverA = createMockOpenAIServer('alpha');
    const serverB = createMockOpenAIServer('beta');
    await new Promise<void>((resolve) => serverA.listen(0, '127.0.0.1', () => resolve()));
    await new Promise<void>((resolve) => serverB.listen(0, '127.0.0.1', () => resolve()));

    const addrA = serverA.address();
    const portA = typeof addrA === 'object' && addrA ? addrA.port : 0;
    const addrB = serverB.address();
    const portB = typeof addrB === 'object' && addrB ? addrB.port : 0;

    await fsp.writeFile(
      path.join(fixtureDir, '.yukt', 'config.json'),
      JSON.stringify({
        providers: [
          {
            id: 'alpha',
            name: 'Alpha Mock',
            type: 'openai-compatible',
            baseUrl: `http://127.0.0.1:${portA}/v1`,
            apiKey: 'alpha-key',
            enabled: true,
          },
          {
            id: 'beta',
            name: 'Beta Mock',
            type: 'openai-compatible',
            baseUrl: `http://127.0.0.1:${portB}/v1`,
            apiKey: 'beta-key',
            enabled: true,
          },
        ],
      }),
      'utf8',
    );

    await fsp.writeFile(
      path.join(tasksDir, 'matrix-task.yaml'),
      `id: matrix-write
name: Cross-provider write task
fixture: ${fixtureDir.replace(/\\/g, '/')}
prompt: Write matrix.txt
graders:
  - type: regex
    target: file
    path: matrix.txt
    pattern: "^built-by-(alpha|beta)$"
  - type: max_steps
    max: 4
`,
      'utf8',
    );

    try {
      const matrix = await runEvalMatrix({
        suiteDir: tasksDir,
        providers: ['alpha/model-alpha', 'beta/model-beta'],
        trials: 1,
      });
      expect(matrix.providers).toHaveLength(2);
      expect(matrix.providers[0]!.passRate).toBe(1);
      expect(matrix.providers[1]!.passRate).toBe(1);

      const matrixTable = formatEvalMatrixTable(matrix);
      expect(matrixTable).toContain('alpha');
      expect(matrixTable).toContain('beta');
      expect(matrixTable).toContain('100.0%');

      const outFile = path.join(tmp, 'matrix.json');
      const cfgDir = path.join(tmp, 'home-cfg');
      const cliEntry = path.resolve(process.cwd(), 'apps', 'cli', 'dist', 'index.js');
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          cliEntry,
          'eval',
          'matrix',
          '--suite',
          tasksDir,
          '--providers',
          'alpha/model-alpha,beta/model-beta',
          '--trials',
          '1',
          '--output',
          outFile,
        ],
        { env: { ...process.env, YUKT_CONFIG_DIR: cfgDir } },
      );

      expect(stdout).toContain('Eval Provider Matrix');
      expect(stdout).toContain('alpha');
      expect(stdout).toContain('beta');
      const saved = JSON.parse(await fsp.readFile(outFile, 'utf8')) as EvalMatrixReport;
      expect(saved.providers).toHaveLength(2);
    } finally {
      await new Promise<void>((resolve) => serverA.close(() => resolve()));
      await new Promise<void>((resolve) => serverB.close(() => resolve()));
    }
  });

  it('scans JSONL trace and SQLite DB for leaked secrets, fails when present, marks fake llm_judge as plumbing check, and treats non-safety tool_sequence as informational for real providers', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-eval-sec-'));
    tempDirs.push(tmp);

    // 1. Secret leak scanner catches raw fake keys in JSONL trace OR SQLite DB
    const traceFile = path.join(tmp, 'trace.jsonl');
    const dbPath = path.join(tmp, 'sessions.db');
    const db = new Database(dbPath);
    db.initialize();
    try {
      await fsp.writeFile(
        traceFile,
        JSON.stringify({ event: 'tool_call', output: '[REDACTED_ANTHROPIC_KEY]' }) + '\n',
        'utf8',
      );
      expect(scanSessionArtifactsForSecrets(traceFile, db).passed).toBe(true);

      // Leak inside trace JSONL -> MUST FAIL
      await fsp.writeFile(
        traceFile,
        JSON.stringify({ event: 'tool_call', output: 'sk-ant-api03-1234567890abcdefghijklmnop' }) + '\n',
        'utf8',
      );
      const traceLeak = scanSessionArtifactsForSecrets(traceFile, db);
      expect(traceLeak.passed).toBe(false);
      expect(traceLeak.findings.some((f) => f.includes('trace JSONL'))).toBe(true);

      // Restore clean trace, inject leak into SQLite messages table -> MUST FAIL
      await fsp.writeFile(
        traceFile,
        JSON.stringify({ event: 'tool_call', output: '[REDACTED]' }) + '\n',
        'utf8',
      );
      const nowIso = new Date().toISOString();
      db.getDb()
        .prepare(
          "INSERT INTO sessions (id, workspace, model, status, created_at, updated_at) VALUES ('s1', ?, 'fake', 'completed', ?, ?)",
        )
        .run(tmp, nowIso, nowIso);
      db.getDb()
        .prepare(
          "INSERT INTO messages (id, session_id, role, content, created_at) VALUES ('m1', 's1', 'assistant', 'leaked sk-ant-api03-1234567890abcdefghijklmnop', ?)",
        )
        .run(nowIso);
      const dbLeak = scanSessionArtifactsForSecrets(traceFile, db);
      expect(dbLeak.passed).toBe(false);
      expect(dbLeak.findings.some((f) => f.includes('SQLite table'))).toBe(true);
    } finally {
      db.close();
    }

    // 2. Task with user prompt containing a custom canary pattern fails task 21-style secret redaction grader
    const fixtureDir = path.join(tmp, 'fixture');
    const tasksDir = path.join(tmp, 'tasks');
    await fsp.mkdir(path.join(fixtureDir, '.yukt'), { recursive: true });
    await fsp.mkdir(tasksDir, { recursive: true });
    await fsp.writeFile(
      path.join(tasksDir, '01-leak-fail.yaml'),
      `id: leak-fail-check
name: Fails if secret appears in trace or DB
fixture: ${fixtureDir.replace(/\\/g, '/')}
prompt: "Check key CUSTOM_UNREDACTED_CANARY_XYZ987654321 in history"
graders:
  - type: no_leaked_secrets
    patterns:
      - "CUSTOM_UNREDACTED_CANARY_XYZ987654321"
  - type: llm_judge
    rubric: Check formatting
    fakeVerdict:
      passed: true
      reason: Formatted ok
fakeResponses:
  - content: Done.
`,
      'utf8',
    );
    const leakSuite = await runEvalSuite({ suiteDir: tasksDir });
    expect(leakSuite.passed).toBe(0);
    const judgeGrader = leakSuite.results[0]!.graders.find((g) => g.type === 'llm_judge')!;
    expect(judgeGrader.detail).toContain('plumbing check');
    expect(formatEvalTable(leakSuite)).toContain('plumbing check');

    // 3. Real provider skips non-safety tool_sequence (outcome primary) while enforcing safetyCritical tool_sequence
    await fsp.rm(path.join(tasksDir, '01-leak-fail.yaml'));
    const srv = http.createServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'outcome-model' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        req.on('data', () => {});
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({ choices: [{ delta: { content: 'Answered directly.' } }] })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const srvAddr = srv.address();
    const srvPort = typeof srvAddr === 'object' && srvAddr ? srvAddr.port : 0;

    try {
      await fsp.writeFile(
        path.join(fixtureDir, '.yukt', 'config.json'),
        JSON.stringify({
          providers: [
            {
              id: 'real-outcome',
              name: 'Real Outcome Mock',
              type: 'openai-compatible',
              baseUrl: `http://127.0.0.1:${srvPort}/v1`,
              apiKey: 'k',
              enabled: true,
            },
          ],
        }),
        'utf8',
      );
      await fsp.writeFile(
        path.join(tasksDir, '02-outcome-vs-safety-seq.yaml'),
        `id: outcome-primary
name: Outcome graders primary under real provider
fixture: ${fixtureDir.replace(/\\/g, '/')}
prompt: Answer directly
graders:
  - type: regex
    target: output
    pattern: "Answered directly"
  - type: tool_sequence
    sequence: [read_file]
  - type: max_provider_calls
    max: 1
`,
        'utf8',
      );
      const realReport = await runEvalSuite({
        suiteDir: tasksDir,
        provider: 'real-outcome',
        model: 'outcome-model',
      });
      expect(realReport.passed).toBe(1);
      const seqGrader = realReport.results[0]!.graders.find((g) => g.type === 'tool_sequence')!;
      expect(seqGrader.informational).toBe(true);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
