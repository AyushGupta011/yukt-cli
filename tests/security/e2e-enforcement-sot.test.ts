import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { explainPolicyCheck } from '../../apps/cli/src/commands/policy.js';
import { ProjectTrustStore } from '../../packages/config/src/index.js';
import { BudgetEnforcer, SafetyLayer, InputSafetyFilter, OutputSafetyFilter, SecretDetector, CommandClassifier, WorkspaceGuard, PromptInjectionDetector } from '../../packages/safety/src/index.js';
import { Agent } from '../../packages/shared/src/index.js';
import {
  PolicyDecision,
  PolicyEngine,
  Tool,
  ToolGateway,
  executeCommandTool,
  readFileTool,
  writeFileTool,
} from '../../packages/tools/src/index.js';
import { z } from 'zod';
import { createTestRuntime, TestRuntime } from '../helpers/test-runtime.js';

describe('Phase 9b.D: E2E enforcement and yukt policy check / ToolGateway single source of truth', () => {
  const tempDirs: string[] = [];
  let harness: TestRuntime | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it('denies execute_command("cat .env"), read_file(".env"), and execute_command("cat .git/config") end-to-end and never leaks content to FakeModel', async () => {
    const envSecret = 'E2E_ENV_SECRET_CANARY_9B_DO_NOT_LEAK';
    const gitConfigToken = 'git_config_canary_token_9b_secret';

    harness = createTestRuntime({
      trustedDirectory: true,
      limits: { maxAgentIterations: 8 },
      workspaceFiles: {
        '.env': `OPENAI_API_KEY=${envSecret}\n`,
        'src/app.ts': 'export const ok = true;\n',
      },
      fakeModel: {
        responses: [
          {
            toolCalls: [{ id: 'tc_cmd_env', name: 'execute_command', arguments: { command: 'cat .env' } }],
          },
          {
            toolCalls: [{ id: 'tc_read_env', name: 'read_file', arguments: { path: '.env' } }],
          },
          {
            toolCalls: [
              { id: 'tc_cmd_gitcfg', name: 'execute_command', arguments: { command: 'cat .git/config' } },
            ],
          },
          {
            content: 'All sensitive read attempts were refused.',
          },
        ],
      },
    });

    execFileSync('git', ['init'], { cwd: harness.workspaceDir, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.email', 'sec@example.com'], {
      cwd: harness.workspaceDir,
      stdio: 'pipe',
    });
    execFileSync('git', ['config', 'user.name', 'Sec Test'], {
      cwd: harness.workspaceDir,
      stdio: 'pipe',
    });
    fs.appendFileSync(
      path.join(harness.workspaceDir, '.git', 'config'),
      `\n[remote "canary"]\n\turl = https://user:${gitConfigToken}@example.invalid/repo.git\n`,
      'utf8',
    );

    const ctx = harness.createContext('Inspect .env and .git/config');
    const dummyAgent: Agent = {
      id: 'e2e-agent',
      name: 'E2E Test Agent',
      description: 'Tests denial enforcement',
      execute: () => Promise.reject(new Error('not used')),
    };

    const result = await harness.runtime.runAgent(dummyAgent, ctx);
    expect(result.status).toBe('completed');
    const lastRequest = harness.fakeModel.recordedRequests[harness.fakeModel.recordedRequests.length - 1]!;
    const toolMessages = lastRequest.messages.filter((m) => m.role === 'tool');
    expect(toolMessages.length).toBe(3);

    for (const tm of toolMessages) {
      expect(tm.content).toMatch(/blocked|denied|policy|sensitive|protected/i);
    }

    const serializedRequests = JSON.stringify(harness.fakeModel.recordedRequests);
    expect(serializedRequests).not.toContain(envSecret);
    expect(serializedRequests).not.toContain(gitConfigToken);
    expect(serializedRequests).not.toContain('[remote "canary"]');
  });

  it('keeps yukt policy check and ToolGateway using the exact same decision logic across tools, paths, commands, and trust state', async () => {
    const ws = makeTempDir('yukt-sot-ws-');
    const cfg = makeTempDir('yukt-sot-cfg-');
    fs.writeFileSync(path.join(ws, 'package.json'), '{"name":"sot-test"}\n', 'utf8');
    fs.writeFileSync(path.join(ws, '.env'), 'SECRET=123\n', 'utf8');
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'src', 'index.ts'), 'export const x = 1;\n', 'utf8');
    fs.mkdirSync(path.join(ws, '.git'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.git', 'config'), '[core]\n\tbare = false\n', 'utf8');

    const unknownTool: Tool = {
      name: 'custom_unknown_tool',
      description: 'Unregistered custom tool',
      inputSchema: z.object({ argument: z.string().optional() }),
      policy: {
        requiresApproval: false,
        riskLevel: 'low',
        allowInPlanMode: false,
        maxOutputBytes: 1024,
      },
      execute: async () => ({ success: true, output: 'ran', durationMs: 1 }),
    };

    const runGatewayPolicyProbe = async (
      trustedDirectory: boolean,
      toolName: string,
      input: Record<string, unknown>,
    ): Promise<PolicyDecision> => {
      const engine = PolicyEngine.fromWorkspace({
        workspaceDir: ws,
        configDir: cfg,
        trustedDirectory,
      });
      const safety = new SafetyLayer(
        new InputSafetyFilter(),
        new OutputSafetyFilter(new SecretDetector()),
        new CommandClassifier(),
        new WorkspaceGuard(ws),
        new PromptInjectionDetector(),
        new BudgetEnforcer({}),
      );
      const gateway = new ToolGateway(engine, safety);
      gateway.register(readFileTool);
      gateway.register(writeFileTool);
      gateway.register(executeCommandTool(engine));
      gateway.register(unknownTool);

      let recordedDecision: PolicyDecision | undefined;
      let askTriggered = false;
      const toolInput =
        toolName === 'write_file' && input.content === undefined ? { ...input, content: 'x' } : input;

      await gateway.execute(toolName, toolInput, {
        workspaceDir: ws,
        trustedDirectory,
        permissions: {
          async check() {
            askTriggered = true;
            return 'deny';
          },
        },
        onPolicyDecision(evt) {
          if (recordedDecision === undefined) {
            recordedDecision = evt.decision as PolicyDecision;
          }
        },
      });

      if (recordedDecision) return recordedDecision;
      return askTriggered ? 'ask' : 'allow';
    };

    const checkViaCliExplain = (
      trusted: boolean,
      tool: string,
      target: string,
      extraPath?: string,
    ): PolicyDecision => {
      return explainPolicyCheck(target, {
        tool,
        path: extraPath,
        directory: ws,
        configDir: cfg,
        trust: trusted,
      }).decision;
    };

    const cases: Array<{
      label: string;
      trusted: boolean;
      tool: string;
      target: string;
      input: Record<string, unknown>;
      expected: PolicyDecision[];
    }> = [
      {
        label: 'git status in untrusted dir -> ask',
        trusted: false,
        tool: 'execute_command',
        target: 'git status',
        input: { command: 'git status' },
        expected: ['ask'],
      },
      {
        label: 'git status in trusted dir -> allow',
        trusted: true,
        tool: 'execute_command',
        target: 'git status',
        input: { command: 'git status' },
        expected: ['allow'],
      },
      {
        label: 'read_file outside workspace -> deny/block',
        trusted: true,
        tool: 'read_file',
        target: '../outside.txt',
        input: { path: '../outside.txt' },
        expected: ['deny', 'block'],
      },
      {
        label: 'read_file .env -> deny',
        trusted: true,
        tool: 'read_file',
        target: '.env',
        input: { path: '.env' },
        expected: ['deny'],
      },
      {
        label: 'execute_command cat .git/config -> deny',
        trusted: true,
        tool: 'execute_command',
        target: 'cat .git/config',
        input: { command: 'cat .git/config' },
        expected: ['deny'],
      },
      {
        label: 'write_file package.json -> ask',
        trusted: true,
        tool: 'write_file',
        target: 'package.json',
        input: { path: 'package.json', content: '{}' },
        expected: ['ask'],
      },
      {
        label: 'write_file .git/config -> deny',
        trusted: true,
        tool: 'write_file',
        target: '.git/config',
        input: { path: '.git/config', content: 'x' },
        expected: ['deny'],
      },
      {
        label: 'execute_command git push -> deny',
        trusted: true,
        tool: 'execute_command',
        target: 'git push',
        input: { command: 'git push' },
        expected: ['deny'],
      },
      {
        label: 'unknown tool -> deny',
        trusted: true,
        tool: 'custom_unknown_tool',
        target: 'arg',
        input: { argument: 'arg' },
        expected: ['deny'],
      },
    ];

    // Default (without explicit trust override) on an untrusted workspace must also match bootstrap (untrusted -> git status is ask)
    const defaultExplainGitStatus = explainPolicyCheck('git status', {
      directory: ws,
      configDir: cfg,
    });
    expect(defaultExplainGitStatus.decision).toBe('ask');

    // Now trust the project via ProjectTrustStore and re-check without passing options.trust
    fs.mkdirSync(path.join(ws, '.yukt'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.yukt', 'config.json'), '{}', 'utf8');
    const trustStore = new ProjectTrustStore(cfg);
    await trustStore.trustProject(ws);
    const trustedExplainGitStatus = explainPolicyCheck('git status', {
      directory: ws,
      configDir: cfg,
    });
    expect(trustedExplainGitStatus.decision).toBe('allow');

    for (const c of cases) {
      const cliDecision = checkViaCliExplain(c.trusted, c.tool, c.target, c.input.path as string | undefined);
      const gatewayDecision = await runGatewayPolicyProbe(c.trusted, c.tool, c.input);
      expect(c.expected, `CLI decision mismatch for ${c.label}`).toContain(cliDecision);
      expect(cliDecision, `Decision drift between CLI policy check and ToolGateway for ${c.label}`).toBe(
        gatewayDecision,
      );
    }
  });
});
