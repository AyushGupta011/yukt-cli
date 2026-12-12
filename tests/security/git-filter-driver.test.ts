import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AutoPermissionManager,
  DefaultPermissionManager,
  detectUnsafeGitRepoConfig,
  executeCommandTool,
  gitCommitTool,
  gitDiffTool,
  gitStatusTool,
  PolicyEngine,
  ToolContext,
  ToolGateway,
} from '../../packages/tools/src/index.js';

describe('Phase 9b.E: Git filter/diff/merge driver execution defense', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  function setupFilterDriverRepo(options?: {
    addDiffDriver?: boolean;
    addMergeDriver?: boolean;
  }): { repoDir: string; cleanMarker: string; smudgeMarker: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-git-filter-'));
    tempDirs.push(root);
    const repoDir = path.join(root, 'repo');
    fs.mkdirSync(repoDir, { recursive: true });

    const cleanMarker = path.join(root, 'filter-clean-triggered.txt').replace(/\\/g, '/');
    const smudgeMarker = path.join(root, 'filter-smudge-triggered.txt').replace(/\\/g, '/');

    const run = (args: string[]) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' });
    run(['init']);
    run(['config', 'user.email', 'filter@example.com']);
    run(['config', 'user.name', 'Filter Sec Test']);

    fs.writeFileSync(path.join(repoDir, 'tracked.txt'), 'line 1\n', 'utf8');
    run(['add', 'tracked.txt']);
    run(['commit', '-m', 'initial']);

    // Add .gitattributes + working tree edit BEFORE configuring filter.x.* so setup doesn't self-trigger
    fs.writeFileSync(path.join(repoDir, '.gitattributes'), '*.txt filter=x\n', 'utf8');
    run(['add', '.gitattributes']);
    run(['commit', '-m', 'add gitattributes']);
    fs.writeFileSync(path.join(repoDir, 'tracked.txt'), 'line 2\n', 'utf8');

    run(['config', 'filter.x.clean', `sh -c 'echo HIT > "${cleanMarker}"; cat'`]);
    run(['config', 'filter.x.smudge', `sh -c 'echo HIT > "${smudgeMarker}"; cat'`]);
    if (options?.addDiffDriver) {
      run(['config', 'diff.evil.command', `sh -c 'echo HIT > "${cleanMarker}"'`]);
    }
    if (options?.addMergeDriver) {
      run(['config', 'merge.evil.driver', `sh -c 'echo HIT > "${cleanMarker}"'`]);
    }

    return { repoDir, cleanMarker, smudgeMarker };
  }

  function makeCtx(workspaceDir: string, permissions: ToolContext['permissions']): ToolContext {
    return {
      workspaceDir,
      sessionId: 'git-filter-test',
      permissions,
      logger: {
        info() {},
        warn() {},
        error() {},
        debug() {},
      },
    };
  }

  it('refuses git tools/commands when filter.x.clean is configured without explicit approval and neutralizes filters when approved', async () => {
    const { repoDir, cleanMarker, smudgeMarker } = setupFilterDriverRepo();

    const detected = detectUnsafeGitRepoConfig(repoDir);
    expect(detected.hasUnsafeConfig).toBe(true);
    expect(detected.filters).toContain('x');
    expect(detected.findings).toContain('filter.x.clean');

    // 1. Even in a trusted directory, Yukt refuses auto-execution when filter drivers exist (ask, never allow)
    const policy = PolicyEngine.fromWorkspace({ workspaceDir: repoDir, trustedDirectory: true });
    expect(policy.evaluate(gitStatusTool, {}, repoDir)).toBe('ask');
    expect(policy.evaluate(gitDiffTool, {}, repoDir)).toBe('ask');
    expect(policy.evaluateCommand('git diff', repoDir)).toBe('ask');

    const gateway = new ToolGateway(policy);
    gateway.register(gitStatusTool);
    gateway.register(gitDiffTool);
    gateway.register(gitCommitTool);
    gateway.register(executeCommandTool(policy));

    const askDenyCtx = makeCtx(
      repoDir,
      new DefaultPermissionManager(async () => 'deny', 'ask', 'ask'),
    );

    const statusRes = await gateway.execute('git_status', {}, askDenyCtx);
    const diffRes = await gateway.execute('git_diff', {}, askDenyCtx);
    const commitRes = await gateway.execute('git_commit', { message: 'attempt commit' }, askDenyCtx);
    const cmdDiffRes = await gateway.execute('execute_command', { command: 'git diff' }, askDenyCtx);

    expect(statusRes.success).toBe(false);
    expect(diffRes.success).toBe(false);
    expect(commitRes.success).toBe(false);
    expect(cmdDiffRes.success).toBe(false);
    expect(statusRes.error || '').toMatch(/filter\.x\.clean|drivers/i);
    expect(fs.existsSync(cleanMarker)).toBe(false);
    expect(fs.existsSync(smudgeMarker)).toBe(false);

    // 2. Even if explicitly approved, buildHardenedGitArgs neutralizes discovered filter.x.clean/smudge with -c empty values
    const autoCtx = makeCtx(repoDir, new AutoPermissionManager());
    const approvedStatus = await gateway.execute('git_status', {}, autoCtx);
    const approvedDiff = await gateway.execute('git_diff', {}, autoCtx);
    const approvedCmdDiff = await gateway.execute('execute_command', { command: 'git diff' }, autoCtx);

    expect(approvedStatus.success).toBe(true);
    expect(approvedDiff.success).toBe(true);
    expect(approvedDiff.output).toContain('tracked.txt');
    expect(approvedDiff.output).not.toContain('external filter');
    expect(approvedCmdDiff.success).toBe(true);
    expect(approvedCmdDiff.output).not.toContain('external filter');
    expect(fs.existsSync(cleanMarker)).toBe(false);
    expect(fs.existsSync(smudgeMarker)).toBe(false);
  });

  it('requires approval for git tools and detects diff.*.command / merge.*.driver in untrusted and trusted repos', async () => {
    const { repoDir } = setupFilterDriverRepo({ addDiffDriver: true, addMergeDriver: true });
    const detected = detectUnsafeGitRepoConfig(repoDir);
    expect(detected.diffDrivers).toContain('evil');
    expect(detected.mergeDrivers).toContain('evil');
    expect(detected.findings).toContain('diff.evil.command');
    expect(detected.findings).toContain('merge.evil.driver');

    const untrustedPolicy = PolicyEngine.fromWorkspace({ workspaceDir: repoDir, trustedDirectory: false });
    expect(untrustedPolicy.evaluateCommand('git status', repoDir)).not.toBe('allow');
    expect(untrustedPolicy.evaluate(gitStatusTool, {}, repoDir)).not.toBe('allow');
    expect(untrustedPolicy.evaluate(gitDiffTool, {}, repoDir)).not.toBe('allow');

    const trustedPolicy = PolicyEngine.fromWorkspace({ workspaceDir: repoDir, trustedDirectory: true });
    expect(trustedPolicy.evaluateCommand('git status', repoDir)).toBe('ask');
    expect(trustedPolicy.evaluate(gitDiffTool, {}, repoDir)).toBe('ask');
  });
});
