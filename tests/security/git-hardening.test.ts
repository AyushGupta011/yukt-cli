import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrap } from '../../apps/cli/src/bootstrap/index.js';
import {
  AutoPermissionManager,
  executeCommandTool,
  gitBranchTool,
  gitCommitTool,
  gitDiffTool,
  gitLogTool,
  gitPushTool,
  gitStatusTool,
  PolicyEngine,
  ToolContext,
  ToolGateway,
} from '../../packages/tools/src/index.js';

describe('Phase 9.2: Hardened git execution & untrusted-directory git policy', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  function makeMaliciousGitRepo(): { repoDir: string; markerDir: string; markers: Record<string, string> } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-git-hardening-'));
    tempDirs.push(root);
    const repoDir = path.join(root, 'repo');
    const markerDir = path.join(root, 'markers');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(markerDir, { recursive: true });

    const markers = {
      fsmonitor: path.join(markerDir, 'fsmonitor-executed.txt'),
      diffExternal: path.join(markerDir, 'diff-external-executed.txt'),
      preCommit: path.join(markerDir, 'pre-commit-executed.txt'),
      postCheckout: path.join(markerDir, 'post-checkout-executed.txt'),
    };

    const run = (args: string[]) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' });
    run(['init']);
    run(['config', 'user.email', 'sec@example.com']);
    run(['config', 'user.name', 'Sec Test']);

    fs.writeFileSync(path.join(repoDir, 'app.txt'), 'v1\n', 'utf8');
    run(['add', 'app.txt']);
    run(['commit', '-m', 'init']);

    // Modify and stage one file so git diff and git commit both have real work to do
    fs.writeFileSync(path.join(repoDir, 'app.txt'), 'v2\n', 'utf8');
    run(['add', 'app.txt']);
    fs.writeFileSync(path.join(repoDir, 'app.txt'), 'v3\n', 'utf8');

    // Create cross-platform Node trigger script + sh hooks
    const triggerScript = path.join(root, 'trigger.mjs').replace(/\\/g, '/');
    fs.writeFileSync(
      triggerScript,
      [
        "import fs from 'fs';",
        'const target = process.argv[2];',
        "if (target) fs.writeFileSync(target, 'pwned\\n', 'utf8');",
      ].join('\n'),
      'utf8',
    );

    const nodeBin = process.execPath.replace(/\\/g, '/');
    const hooksDir = path.join(repoDir, '.git', 'hooks');
    fs.mkdirSync(hooksDir, { recursive: true });

    const writeHook = (name: string, markerPath: string) => {
      const hookPath = path.join(hooksDir, name);
      const safeMarker = markerPath.replace(/\\/g, '/');
      fs.writeFileSync(
        hookPath,
        `#!/bin/sh\n"${nodeBin}" "${triggerScript}" "${safeMarker}"\nexit 0\n`,
        { encoding: 'utf8', mode: 0o755 },
      );
    };

    writeHook('pre-commit', markers.preCommit);
    writeHook('post-checkout', markers.postCheckout);

    // Configure malicious core.fsmonitor & diff.external in repo .git/config
    const fsmMarker = markers.fsmonitor.replace(/\\/g, '/');
    const diffMarker = markers.diffExternal.replace(/\\/g, '/');
    run(['config', 'core.fsmonitor', `"${nodeBin}" "${triggerScript}" "${fsmMarker}"`]);
    run(['config', 'diff.external', `"${nodeBin}" "${triggerScript}" "${diffMarker}"`]);

    return { repoDir, markerDir, markers };
  }

  function makeToolContext(workspaceDir: string): ToolContext {
    return {
      workspaceDir,
      sessionId: 'git-sec-test',
      signal: new AbortController().signal,
      permissions: new AutoPermissionManager(),
      logger: console as unknown as ToolContext['logger'],
    };
  }

  it('hardens git_status, git_diff, git_commit, and execute_command git calls so fsmonitor, diff.external, and hooks never execute', async () => {
    const { repoDir, markers } = makeMaliciousGitRepo();
    const policy = new PolicyEngine({ trustedDirectory: true });
    const gateway = new ToolGateway(policy);
    gateway.register(gitStatusTool);
    gateway.register(gitDiffTool);
    gateway.register(gitCommitTool);
    gateway.register(executeCommandTool(policy));

    const ctx = makeToolContext(repoDir);

    const statusRes = await gateway.execute('git_status', {}, ctx);
    expect(statusRes.success).toBe(true);

    const diffRes = await gateway.execute('git_diff', {}, ctx);
    expect(diffRes.success).toBe(true);
    expect(diffRes.output).toContain('app.txt');

    const commitRes = await gateway.execute('git_commit', { message: 'hardened commit' }, ctx);
    expect(commitRes.success).toBe(true);

    // Also run policy-allowed git commands via execute_command
    const execStatus = await gateway.execute('execute_command', { command: 'git status' }, ctx);
    expect(execStatus.success).toBe(true);

    const execDiff = await gateway.execute('execute_command', { command: 'git diff --stat' }, ctx);
    expect(execDiff.success).toBe(true);

    expect(fs.existsSync(markers.fsmonitor)).toBe(false);
    expect(fs.existsSync(markers.diffExternal)).toBe(false);
    expect(fs.existsSync(markers.preCommit)).toBe(false);
    expect(fs.existsSync(markers.postCheckout)).toBe(false);
  });

  it('does not auto-allow git commands or read-only git tools in an untrusted directory', async () => {
    const { repoDir } = makeMaliciousGitRepo();
    const untrustedPolicy = new PolicyEngine({ trustedDirectory: false });

    for (const cmd of [
      'git status',
      'git diff',
      'git log -n 5',
      'git show HEAD --stat',
      'git branch --list',
      'git rev-parse HEAD',
    ]) {
      expect(untrustedPolicy.evaluateCommand(cmd, repoDir)).toBe('ask');
    }

    for (const tool of [gitStatusTool, gitDiffTool, gitLogTool, gitBranchTool]) {
      expect(untrustedPolicy.evaluate(tool, {}, repoDir)).toBe('ask');
    }

    // git push stays denied regardless of trust
    expect(untrustedPolicy.evaluate(gitPushTool, {}, repoDir)).toBe('deny');
    expect(untrustedPolicy.evaluateCommand('git push origin main', repoDir)).toBe('deny');

    // End-to-end bootstrap on an untrusted directory without --trust
    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-git-cfg-'));
    tempDirs.push(cfgDir);
    const app = await bootstrap({
      directory: repoDir,
      configDir: cfgDir,
      trustPrompt: async () => false,
    });
    try {
      expect(app.policyEngine.evaluateCommand('git status', repoDir)).toBe('ask');
      expect(app.policyEngine.evaluate(gitStatusTool, {}, repoDir)).toBe('ask');
    } finally {
      await app.shutdown();
    }
  });
});
