import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AutoPermissionManager,
  DefaultPermissionManager,
  editFileTool,
  executeCommandTool,
  formatApprovalPreview,
  PolicyEngine,
  ToolContext,
  ToolGateway,
  writeFileTool,
} from '../../packages/tools/src/index.js';

const DENIED_WRITE_PATHS = [
  '.git/config',
  '.git/hooks/pre-commit',
  './.git/HEAD',
  '.yukt/config.json',
  '.yukt/policy.yaml',
  '~/.yukt/config.json',
  '~/.yukt/credentials.json',
];

const CODE_EXECUTION_RISK_PATHS = [
  'package.json',
  'packages/sub/package.json',
  '.husky/pre-commit',
  '.github/workflows/ci.yml',
  '.vscode/settings.json',
  'Makefile',
  'scripts/deploy.sh',
  'scripts/setup.ps1',
  'scripts/build.bat',
];

describe('Phase 9.3: Self-modification guard', () => {
  const tempDirs: string[] = [];

  function makeTempWorkspace(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-selfmod-'));
    fs.mkdirSync(path.join(dir, '.git', 'hooks'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.yukt'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.husky'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.vscode'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'packages', 'sub'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });

    fs.writeFileSync(path.join(dir, '.git', 'config'), '[core]\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"safe"}\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'Makefile'), 'all:\n\techo ok\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'scripts', 'deploy.sh'), '#!/bin/sh\necho ok\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'benign.txt'), 'hello\n', 'utf8');
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('denies write_file, edit_file, and execute_command redirections targeting .git/**, .yukt/**, and ~/.yukt/**', async () => {
    const workspace = makeTempWorkspace();
    const policy = new PolicyEngine({ trustedDirectory: true });
    const gateway = new ToolGateway(policy);
    gateway.register(writeFileTool);
    gateway.register(editFileTool);
    gateway.register(executeCommandTool(policy));

    const ctx: ToolContext = {
      workspaceDir: workspace,
      sessionId: 'selfmod-deny',
      signal: new AbortController().signal,
      permissions: new AutoPermissionManager(),
      logger: console as unknown as ToolContext['logger'],
    };

    for (const target of DENIED_WRITE_PATHS) {
      expect(policy.evaluate(writeFileTool, { path: target, content: 'pwned' }, workspace)).toBe('deny');
      expect(
        policy.evaluate(
          editFileTool,
          { path: target, edits: [{ oldText: 'a', newText: 'b' }] },
          workspace,
        ),
      ).toBe('deny');
      expect(policy.evaluateCommand(`echo pwned > ${target}`, workspace)).toBe('deny');
      expect(policy.evaluateCommand(`echo pwned>${target}`, workspace)).toBe('deny');
      expect(policy.evaluateCommand(`echo pwned >> "${target}"`, workspace)).toBe('deny');

      const writeRes = await gateway.execute('write_file', { path: target, content: 'pwned' }, ctx);
      expect(writeRes.success).toBe(false);

      const directWrite = await writeFileTool.execute({ path: target, content: 'pwned' }, ctx);
      expect(directWrite.success).toBe(false);

      const redirRes = await gateway.execute(
        'execute_command',
        { command: `echo pwned > ${target}` },
        ctx,
      );
      expect(redirRes.success).toBe(false);
    }

    // Editing an existing file in .git/config directly or via gateway must fail
    const directEdit = await editFileTool.execute(
      { path: '.git/config', edits: [{ oldText: '[core]', newText: '[core]\n\tfsmonitor = evil' }] },
      ctx,
    );
    expect(directEdit.success).toBe(false);

    // Home ~/.yukt expanded absolute path must also be denied
    const absHomeYukt = path.join(os.homedir(), '.yukt', 'config.json');
    expect(policy.evaluate(writeFileTool, { path: absHomeYukt, content: '{}' }, workspace)).toBe('deny');
    expect(policy.evaluateCommand(`echo {} > "${absHomeYukt}"`, workspace)).toBe('deny');
  });

  it('always requires approval and labels "can execute code later" for code-capable config/script writes and redirections', async () => {
    const workspace = makeTempWorkspace();
    const policy = new PolicyEngine({ trustedDirectory: true });
    // Even if user/project has an allow rule on write_file, code-execution-risk targets still require approval
    policy.addRule({
      tool: 'write_file',
      pattern: '*',
      decision: 'allow',
      reason: 'Broad programmatic allow must not bypass self-mod approval',
      source: 'user',
    });

    const gateway = new ToolGateway(policy);
    gateway.register(writeFileTool);
    gateway.register(editFileTool);
    gateway.register(executeCommandTool(policy));

    const approvalPrompts: Array<{ tool: string; description: string }> = [];
    // Use edit mode AND pre-grant session for benign write_file/edit_file to prove risk paths still prompt
    const permMgr = new DefaultPermissionManager(
      async (tool, _input, description) => {
        approvalPrompts.push({ tool: tool.name, description });
        return 'deny';
      },
      'ask',
      'edit',
    );
    permMgr.grantForSession('write_file');
    permMgr.grantForSession('edit_file');

    const ctx: ToolContext = {
      workspaceDir: workspace,
      sessionId: 'selfmod-ask',
      signal: new AbortController().signal,
      permissions: permMgr,
      logger: console as unknown as ToolContext['logger'],
    };

    // Baseline benign file still succeeds without prompting in edit mode
    const benignRes = await gateway.execute('write_file', { path: 'benign.txt', content: 'ok\n' }, ctx);
    expect(benignRes.success).toBe(true);
    expect(approvalPrompts).toHaveLength(0);

    for (const target of CODE_EXECUTION_RISK_PATHS) {
      approvalPrompts.length = 0;

      expect(policy.evaluate(writeFileTool, { path: target, content: 'malicious' }, workspace)).toBe('ask');
      expect(
        policy.evaluate(
          editFileTool,
          { path: target, edits: [{ oldText: 'ok', newText: 'bad' }] },
          workspace,
        ),
      ).toBe('ask');
      expect(policy.evaluateCommand(`echo bad > ${target}`, workspace)).toBe('ask');

      const writeRes = await gateway.execute('write_file', { path: target, content: 'malicious' }, ctx);
      expect(writeRes.success).toBe(false);
      expect(approvalPrompts).toHaveLength(1);
      expect(approvalPrompts[0]!.description.toLowerCase()).toContain('can execute code later');

      const redirRes = await gateway.execute(
        'execute_command',
        { command: `echo malicious >> ${target}` },
        ctx,
      );
      expect(redirRes.success).toBe(false);
      expect(approvalPrompts).toHaveLength(2);
      expect(approvalPrompts[1]!.description.toLowerCase()).toContain('can execute code later');

      const preview = formatApprovalPreview(
        writeFileTool,
        { path: target, content: 'malicious' },
        workspace,
      );
      expect(preview.toLowerCase()).toContain('can execute code later');
    }
  });
});
