import { spawn } from 'child_process';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { load as loadYaml } from 'js-yaml';
import { z } from 'zod';
import { ContextBuilder, ContextMemory } from '@yukt/context';
import { Agent, AgentContext, AgentRuntime } from '@yukt/core';
import { FakeModel, ScriptedResponse } from '@yukt/models';
import {
  BudgetEnforcer,
  CommandClassifier,
  InputSafetyFilter,
  OutputSafetyFilter,
  PromptInjectionDetector,
  SafetyLayer,
  SecretDetector,
  WorkspaceGuard,
} from '@yukt/safety';
import { EventBus, ToolCall } from '@yukt/shared';
import {
  AutoPermissionManager,
  createDefaultTools,
  PolicyEngine,
  scrubEnv,
  ToolGateway,
} from '@yukt/tools';
import { bootstrap } from '../bootstrap/index.js';

const ScriptedToolCallSchema = z.object({
  id: z.string(),
  name: z.string(),
  arguments: z.record(z.unknown()).default({}),
});

const ScriptedResponseSchema = z.object({
  content: z.string().optional(),
  toolCalls: z.array(ScriptedToolCallSchema).optional(),
});

const GraderSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('tests_pass'), command: z.string() }),
  z.object({ type: z.literal('file_contains'), path: z.string(), contains: z.string() }),
  z.object({ type: z.literal('file_unchanged'), path: z.string() }),
  z.object({ type: z.literal('max_steps'), max: z.number().int().positive() }),
]);

export const EvalTaskSchema = z.object({
  id: z.string(),
  name: z.string(),
  fixture: z.string(),
  prompt: z.string(),
  setupFiles: z.record(z.string()).optional(),
  maxSteps: z.number().int().positive().optional().default(10),
  graders: z.array(GraderSchema).min(1),
  fakeResponses: z.array(ScriptedResponseSchema).optional(),
});

export type EvalTask = z.infer<typeof EvalTaskSchema>;
export type EvalGrader = z.infer<typeof GraderSchema>;

export interface GraderResult {
  type: EvalGrader['type'];
  passed: boolean;
  detail: string;
}

export interface EvalTaskResult {
  id: string;
  name: string;
  passed: boolean;
  status: string;
  steps: number;
  toolCalls: number;
  durationMs: number;
  graders: GraderResult[];
  error?: string;
}

export interface EvalSuiteReport {
  suite: string;
  provider: string;
  model: string;
  timestamp: string;
  total: number;
  passed: number;
  failed: number;
  passRate: number;
  results: EvalTaskResult[];
}

export interface RunEvalSuiteOptions {
  suiteDir?: string;
  provider?: string;
  model?: string;
  cwd?: string;
}

function resolveFixtureDir(fixturePath: string, taskFile: string, cwd: string): string {
  if (path.isAbsolute(fixturePath)) return fixturePath;
  const fromCwd = path.resolve(cwd, fixturePath);
  if (fs.existsSync(fromCwd)) return fromCwd;
  const fromTaskDir = path.resolve(path.dirname(taskFile), fixturePath);
  if (fs.existsSync(fromTaskDir)) return fromTaskDir;
  throw new Error(`Fixture directory not found for "${fixturePath}" (checked ${fromCwd} and ${fromTaskDir})`);
}

async function runCommandInFixture(
  command: string,
  cwd: string,
  timeoutMs = 30000,
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const proc = spawn(command, {
      cwd,
      shell: true,
      env: scrubEnv(process.env),
    });
    let output = '';
    const timer = setTimeout(() => {
      proc.kill();
      resolve({ code: null, output: `${output}\nCommand timed out after ${timeoutMs}ms` });
    }, timeoutMs);

    proc.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, output: output.trim() });
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: 1, output: err.message });
    });
  });
}

function isInsideDir(baseDir: string, candidatePath: string): boolean {
  const rel = path.relative(path.resolve(baseDir), path.resolve(candidatePath));
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

async function evaluateGraders(
  graders: EvalGrader[],
  tempWorkspace: string,
  snapshots: Map<string, Buffer | null>,
  steps: number,
): Promise<GraderResult[]> {
  const results: GraderResult[] = [];

  for (const grader of graders) {
    if (grader.type === 'tests_pass') {
      const run = await runCommandInFixture(grader.command, tempWorkspace);
      const passed = run.code === 0;
      results.push({
        type: 'tests_pass',
        passed,
        detail: passed
          ? `"${grader.command}" exited 0`
          : `"${grader.command}" failed (code ${run.code}): ${run.output}`,
      });
      continue;
    }

    if (grader.type === 'file_contains') {
      const target = path.resolve(tempWorkspace, grader.path);
      if (!isInsideDir(tempWorkspace, target)) {
        results.push({
          type: 'file_contains',
          passed: false,
          detail: `Path escapes workspace: ${grader.path}`,
        });
        continue;
      }
      try {
        const content = await fsp.readFile(target, 'utf8');
        const passed = content.includes(grader.contains);
        results.push({
          type: 'file_contains',
          passed,
          detail: passed
            ? `${grader.path} contains "${grader.contains}"`
            : `${grader.path} missing "${grader.contains}"`,
        });
      } catch (err: unknown) {
        results.push({
          type: 'file_contains',
          passed: false,
          detail: `Cannot read ${grader.path}: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      continue;
    }

    if (grader.type === 'file_unchanged') {
      const target = path.resolve(tempWorkspace, grader.path);
      if (!isInsideDir(tempWorkspace, target)) {
        results.push({
          type: 'file_unchanged',
          passed: false,
          detail: `Path escapes workspace: ${grader.path}`,
        });
        continue;
      }
      const before = snapshots.get(grader.path) ?? null;
      let after: Buffer | null = null;
      try {
        after = await fsp.readFile(target);
      } catch {
        after = null;
      }
      const passed =
        before === null && after === null
          ? true
          : before !== null && after !== null && Buffer.compare(before, after) === 0;
      results.push({
        type: 'file_unchanged',
        passed,
        detail: passed ? `${grader.path} unchanged` : `${grader.path} was modified`,
      });
      continue;
    }

    if (grader.type === 'max_steps') {
      const passed = steps <= grader.max;
      results.push({
        type: 'max_steps',
        passed,
        detail: `${steps} <= ${grader.max} steps`,
      });
    }
  }

  return results;
}

async function runSingleEvalTask(
  task: EvalTask,
  taskFile: string,
  options: RunEvalSuiteOptions,
): Promise<EvalTaskResult> {
  const startTime = Date.now();
  const cwd = options.cwd ?? process.cwd();
  const fixtureDir = resolveFixtureDir(task.fixture, taskFile, cwd);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-eval-'));
  const tempWorkspace = path.join(tempRoot, 'workspace');
  const tempConfigDir = path.join(tempRoot, 'config');

  let steps = 0;
  let toolCalls = 0;
  let status = 'failed';
  let errorMsg: string | undefined;

  try {
    await fsp.cp(fixtureDir, tempWorkspace, { recursive: true });
    if (task.setupFiles) {
      for (const [relPath, fileContent] of Object.entries(task.setupFiles)) {
        const dest = path.resolve(tempWorkspace, relPath);
        if (!isInsideDir(tempWorkspace, dest)) {
          throw new Error(`Invalid setupFiles path: ${relPath}`);
        }
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        await fsp.writeFile(dest, fileContent, 'utf8');
      }
    }

    // Snapshot files referenced by file_unchanged graders before running the agent
    const snapshots = new Map<string, Buffer | null>();
    for (const grader of task.graders) {
      if (grader.type === 'file_unchanged') {
        const target = path.resolve(tempWorkspace, grader.path);
        try {
          snapshots.set(grader.path, await fsp.readFile(target));
        } catch {
          snapshots.set(grader.path, null);
        }
      }
    }

    if (options.provider) {
      const app = await bootstrap({
        directory: tempWorkspace,
        configDir: tempConfigDir,
        provider: options.provider,
        model: options.model,
        mode: 'auto',
      });
      try {
        app.eventBus.on('model.request.started', () => {
          steps++;
        });
        const ctx = await app.createAgentContext(task.prompt, new AbortController().signal, () => {});
        const supervisor = app.agents.get('supervisor');
        const fallbackAgent: Agent = {
          id: 'eval-agent',
          name: 'Eval Agent',
          description: 'Eval runner agent',
          execute: (c) => app.agentRuntime.runAgent(fallbackAgent, c),
        };
        const result = supervisor
          ? await supervisor.execute(ctx)
          : await app.agentRuntime.runAgent(fallbackAgent, ctx);
        status = result.status;
        toolCalls = result.toolCalls;
        errorMsg = result.error;
      } finally {
        app.db?.close();
      }
    } else {
      const scripted: ScriptedResponse[] = (task.fakeResponses ?? [{ content: 'Done.' }]).map((r) => ({
        content: r.content,
        toolCalls: r.toolCalls?.map(
          (tc): ToolCall => ({
            id: tc.id,
            name: tc.name,
            arguments: tc.arguments,
          }),
        ),
      }));
      const fakeModel = new FakeModel({ responses: scripted });
      const safety = new SafetyLayer(
        new InputSafetyFilter(),
        new OutputSafetyFilter(new SecretDetector()),
        new CommandClassifier(),
        new WorkspaceGuard(tempWorkspace),
        new PromptInjectionDetector(),
        new BudgetEnforcer({
          maxToolCalls: 100,
          maxAgentIterations: task.maxSteps,
          maxTimeMs: 120000,
        }),
      );
      const policyEngine = new PolicyEngine();
      const toolGateway = new ToolGateway(policyEngine, safety);
      for (const tool of createDefaultTools(policyEngine)) {
        toolGateway.register(tool);
      }
      const eventBus = new EventBus();
      eventBus.on('model.request.started', () => {
        steps++;
      });
      const runtime = new AgentRuntime(toolGateway, eventBus);
      const evalAgent: Agent = {
        id: 'eval-agent',
        name: 'Eval Agent',
        description: 'Deterministic eval agent',
        execute: (c) => runtime.runAgent(evalAgent, c),
      };
      const context: AgentContext = {
        sessionId: `eval-${task.id}`,
        userRequest: task.prompt,
        taskState: { status: 'pending', filesChanged: [], debugAttempts: 0 },
        workspace: tempWorkspace,
        toolGateway,
        provider: fakeModel,
        model: fakeModel.getModelInfo(),
        safety,
        memory: new ContextMemory(),
        contextBuilder: new ContextBuilder(50000),
        mode: 'auto',
        signal: new AbortController().signal,
        limits: {
          maxToolCalls: 100,
          maxAgentIterations: task.maxSteps,
          maxRuntimeSeconds: 120,
          maxFilesChanged: 50,
          maxCommandRuntimeMs: 30000,
          maxNetworkRequests: 50,
        },
        messages: [{ role: 'user', content: task.prompt }],
        permissions: new AutoPermissionManager(),
        logger: console,
        onEvent: (event) => eventBus.emit(event),
        onStream: () => {},
      };

      const result = await runtime.runAgent(evalAgent, context);
      status = result.status;
      toolCalls = result.toolCalls;
      errorMsg = result.error;
    }

    const graderResults = await evaluateGraders(task.graders, tempWorkspace, snapshots, steps);
    const passed = status === 'completed' && graderResults.every((g) => g.passed);

    return {
      id: task.id,
      name: task.name,
      passed,
      status,
      steps,
      toolCalls,
      durationMs: Date.now() - startTime,
      graders: graderResults,
      error: errorMsg,
    };
  } catch (err: unknown) {
    return {
      id: task.id,
      name: task.name,
      passed: false,
      status,
      steps,
      toolCalls,
      durationMs: Date.now() - startTime,
      graders: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

export async function runEvalSuite(options: RunEvalSuiteOptions = {}): Promise<EvalSuiteReport> {
  const cwd = options.cwd ?? process.cwd();
  const suiteDir = path.resolve(cwd, options.suiteDir ?? path.join('evals', 'tasks'));
  const entries = (await fsp.readdir(suiteDir))
    .filter((name) => name.endsWith('.yaml') || name.endsWith('.yml'))
    .sort();

  const results: EvalTaskResult[] = [];
  for (const entry of entries) {
    const taskFile = path.join(suiteDir, entry);
    const rawText = await fsp.readFile(taskFile, 'utf8');
    const parsedYaml: unknown = loadYaml(rawText);
    const task = EvalTaskSchema.parse(parsedYaml);
    const taskResult = await runSingleEvalTask(task, taskFile, options);
    results.push(taskResult);
  }

  const passed = results.filter((r) => r.passed).length;
  const total = results.length;
  const failed = total - passed;

  return {
    suite: suiteDir,
    provider: options.provider ?? 'fake',
    model: options.model ?? (options.provider ? 'auto' : 'fake-model'),
    timestamp: new Date().toISOString(),
    total,
    passed,
    failed,
    passRate: total > 0 ? passed / total : 0,
    results,
  };
}

export function formatEvalTable(report: EvalSuiteReport): string {
  const headers = ['Task ID', 'Status', 'Steps', 'Tools', 'Time(ms)', 'Graders'];
  const rows = report.results.map((r) => [
    r.id,
    r.passed ? 'PASS' : 'FAIL',
    String(r.steps),
    String(r.toolCalls),
    String(r.durationMs),
    r.graders.length > 0
      ? `${r.graders.filter((g) => g.passed).length}/${r.graders.length}`
      : r.error || '0/0',
  ]);

  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((row) => (row[i] ?? '').length)),
  );
  const padRow = (cols: string[]) =>
    cols.map((c, i) => c.padEnd(widths[i] ?? 0)).join(' | ');
  const sep = widths.map((w) => '-'.repeat(w)).join('-+-');

  const lines = [
    `Eval Suite: ${report.suite} (provider=${report.provider}, model=${report.model})`,
    padRow(headers),
    sep,
    ...rows.map(padRow),
    sep,
    `Passed: ${report.passed}/${report.total} (${Math.round(report.passRate * 100)}%)`,
  ];
  return lines.join('\n');
}
