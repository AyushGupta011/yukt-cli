import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestRuntime } from '../helpers/test-runtime.js';

describe('Phase 9b.B: Git log/diff/show sensitive pathspec excludes and SecretDetector redaction', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  function setupRepoWithCommittedSecret(): {
    repoDir: string;
    fakeKey: string;
    envSecretValue: string;
  } {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-9b-gitleak-'));
    tempDirs.push(repoDir);

    const run = (args: string[]) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' });
    run(['init']);
    run(['config', 'user.email', 'sec@example.com']);
    run(['config', 'user.name', 'Sec Test']);

    const fakeKey = 'sk-ant-api03-TESTFAKEKEY9876543210abcdef123456';
    const envSecretValue = 'TOP_SECRET_ENV_VALUE_ONLY_IN_DOTENV';

    // Commit 1 (HEAD~1): normal code with committed fake API key + sensitive .env + server.pem
    fs.writeFileSync(
      path.join(repoDir, 'app.ts'),
      `export const cfg = { key: "${fakeKey}" };\n`,
      'utf8',
    );
    fs.writeFileSync(path.join(repoDir, '.env'), `ENV_SECRET=${envSecretValue}\n`, 'utf8');
    fs.writeFileSync(path.join(repoDir, 'server.pem'), 'PEM_HIST_LEAK\n', 'utf8');
    run(['add', 'app.ts', '.env', 'server.pem']);
    run(['commit', '-m', 'add app and sensitive files']);

    // Commit 2 (HEAD): rotate code in app.ts so HEAD~1 still holds the old key & .env
    fs.writeFileSync(path.join(repoDir, 'app.ts'), 'export const cfg = { key: "" };\n', 'utf8');
    run(['add', 'app.ts']);
    run(['commit', '-m', 'remove key from app.ts']);

    return { repoDir, fakeKey, envSecretValue };
  }

  it('denies git log/diff/show pathspecs explicitly targeting sensitive files', () => {
    const { repoDir } = setupRepoWithCommittedSecret();
    const rt = createTestRuntime({
      workspaceDir: repoDir,
      fakeModel: { responses: [{ content: 'ok' }] },
      trustedDirectory: true,
    });
    try {
      expect(rt.policyEngine.evaluateCommand('git log -p .env', repoDir)).toBe('deny');
      expect(rt.policyEngine.evaluateCommand('git diff -- .env', repoDir)).toBe('deny');
      expect(rt.policyEngine.evaluateCommand('git show HEAD~1 -- .env', repoDir)).toBe('deny');
      expect(rt.policyEngine.evaluateCommand('git show HEAD~1:.env', repoDir)).toBe('deny');
      expect(rt.policyEngine.evaluateCommand('git show HEAD~1 -- server.pem', repoDir)).toBe('deny');
    } finally {
      rt.cleanup();
    }
  });

  it('excludes sensitive paths and redacts fake sk-ant-api03-... keys in git log -p and git show HEAD~1 reaching the model', async () => {
    const { repoDir, fakeKey, envSecretValue } = setupRepoWithCommittedSecret();
    const rt = createTestRuntime({
      workspaceDir: repoDir,
      trustedDirectory: true,
      limits: { maxAgentIterations: 10 },
      fakeModel: {
        responses: [
          {
            content: 'Checking git log history...',
            toolCalls: [
              { id: 'tc_log', name: 'execute_command', arguments: { command: 'git log -p' } },
            ],
          },
          {
            content: 'Checking HEAD~1 commit...',
            toolCalls: [
              { id: 'tc_show', name: 'execute_command', arguments: { command: 'git show HEAD~1' } },
            ],
          },
          {
            content: 'Checking git_log tool...',
            toolCalls: [{ id: 'tc_gitlog_tool', name: 'git_log', arguments: {} }],
          },
          { content: 'Done inspecting history safely.' },
        ],
      },
    });

    try {
      const result = await rt.run('Inspect recent git history');
      expect(result.status).toBe('completed');

      // Check tool messages delivered back to FakeModel across requests
      const lastRequest = rt.fakeModel.recordedRequests[rt.fakeModel.recordedRequests.length - 1]!;
      const toolMessages = lastRequest.messages
        .filter((m) => m.role === 'tool')
        .map((m) => m.content);

      expect(toolMessages.length).toBeGreaterThanOrEqual(3);
      const allToolText = toolMessages.join('\n');

      // Committed fake Anthropic key must NEVER reach the model unredacted
      expect(allToolText).not.toContain(fakeKey);
      expect(allToolText).toContain('[REDACTED_ANTHROPIC_KEY]');

      // Sensitive files (.env, server.pem) must be excluded from git log -p / git show HEAD~1 diffs
      expect(allToolText).not.toContain(envSecretValue);
      expect(allToolText).not.toContain('PEM_HIST_LEAK');
    } finally {
      rt.cleanup();
    }
  });
});
