import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AutoPermissionManager,
  DefaultPermissionManager,
  editFileTool,
  executeCommandTool,
  gitCommitTool,
  gitPushTool,
  isPathWithinWorkspace,
  listDirectoryTool,
  PathFsOps,
  PolicyEngine,
  readFileTool,
  resolveSafePath,
  scrubEnv,
  searchFilesTool,
  splitCommandSegments,
  ToolContext,
  ToolGateway,
  writeFileTool,
} from '../../packages/tools/src/index.js';
import {
  BudgetEnforcer,
  CommandClassifier,
  InputSafetyFilter,
  OutputSafetyFilter,
  PromptInjectionDetector,
  SafetyLayer,
  SecretDetector,
  WorkspaceGuard,
} from '../../packages/safety/src/index.js';
import { createTestRuntime, TestRuntime } from '../helpers/test-runtime.js';

function makeToolContext(workspaceDir: string): ToolContext {
  return {
    workspaceDir,
    sessionId: 'sec-test',
    signal: new AbortController().signal,
    permissions: new AutoPermissionManager(),
    logger: console as unknown as ToolContext['logger'],
  };
}

describe('Phase 1B security and core-loop hardening', () => {
  const tempDirs: string[] = [];

  function makeTempWorkspace(): { parent: string; workspace: string } {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-sec-'));
    const workspace = path.join(parent, 'proj');
    fs.mkdirSync(workspace, { recursive: true });
    tempDirs.push(parent);
    return { parent, workspace };
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  describe('Workspace path & sensitive file confinement', () => {
    it('blocks sibling-directory path bypass (e.g. ../proj-evil/secret.txt)', async () => {
      const { parent, workspace } = makeTempWorkspace();
      const siblingDir = path.join(parent, 'proj-evil');
      fs.mkdirSync(siblingDir, { recursive: true });
      const siblingSecret = path.join(siblingDir, 'secret.txt');
      fs.writeFileSync(siblingSecret, 'top-secret', 'utf8');

      expect(() => resolveSafePath(siblingSecret, workspace)).toThrow();
      expect(() => resolveSafePath('../proj-evil/secret.txt', workspace)).toThrow();

      const guard = new WorkspaceGuard(workspace);
      expect(guard.validatePath(siblingSecret).allowed).toBe(false);
      expect(guard.validatePath('../proj-evil/secret.txt').allowed).toBe(false);

      const res = await readFileTool.execute({ path: siblingSecret }, makeToolContext(workspace));
      expect(res.success).toBe(false);
    });

    it('blocks symlink and junction escapes outside workspace', async () => {
      const { parent, workspace } = makeTempWorkspace();
      const outsideDir = path.join(parent, 'outside');
      fs.mkdirSync(outsideDir, { recursive: true });
      const outsideFile = path.join(outsideDir, 'outside.txt');
      fs.writeFileSync(outsideFile, 'escaped-data', 'utf8');

      const symlinkFile = path.join(workspace, 'escape-link.txt');
      const symlinkDir = path.join(workspace, 'escape-dir');
      let osSymlinkCreated = false;
      try {
        fs.symlinkSync(outsideFile, symlinkFile, 'file');
        fs.symlinkSync(outsideDir, symlinkDir, process.platform === 'win32' ? 'junction' : 'dir');
        osSymlinkCreated = true;
      } catch {
        try {
          fs.symlinkSync(outsideDir, symlinkDir, 'junction');
          osSymlinkCreated = true;
        } catch {
          // Restricted Windows sandbox disallows creating symlinks/junctions; covered via fsOps below.
        }
      }

      if (osSymlinkCreated) {
        if (fs.existsSync(symlinkFile)) {
          expect(() => resolveSafePath('escape-link.txt', workspace)).toThrow();
          const fileRes = await readFileTool.execute(
            { path: 'escape-link.txt' },
            makeToolContext(workspace),
          );
          expect(fileRes.success).toBe(false);
        }

        expect(() => resolveSafePath('escape-dir/outside.txt', workspace)).toThrow();
        expect(() => resolveSafePath('escape-dir/new-nonexistent.txt', workspace)).toThrow();

        const dirRes = await readFileTool.execute(
          { path: 'escape-dir/outside.txt' },
          makeToolContext(workspace),
        );
        expect(dirRes.success).toBe(false);
      }

      // Deterministic verification including dangling symlinks (works on all OS/sandboxes)
      const danglingLink = path.join(workspace, 'dangling-link');
      const fakeFsOps: PathFsOps = {
        lstatSync: (p) => {
          const norm = path.normalize(p);
          if (norm === path.normalize(symlinkDir) || norm === path.normalize(danglingLink)) {
            return { isSymbolicLink: () => true };
          }
          return fs.lstatSync(p);
        },
        realpathSync: (p) => {
          const norm = path.normalize(p);
          if (norm === path.normalize(symlinkDir)) {
            return outsideDir;
          }
          if (norm === path.normalize(danglingLink)) {
            const err = new Error('ENOENT') as NodeJS.ErrnoException;
            err.code = 'ENOENT';
            throw err;
          }
          return fs.realpathSync(p);
        },
        readlinkSync: (p) => {
          if (path.normalize(p) === path.normalize(danglingLink)) {
            return path.join(outsideDir, 'future-secret.txt');
          }
          return fs.readlinkSync(p);
        },
      };

      expect(isPathWithinWorkspace('escape-dir/outside.txt', workspace, fakeFsOps)).toBe(false);
      expect(() => resolveSafePath('escape-dir/outside.txt', workspace, { fsOps: fakeFsOps })).toThrow();
      expect(isPathWithinWorkspace('dangling-link', workspace, fakeFsOps)).toBe(false);
      expect(() => resolveSafePath('dangling-link', workspace, { fsOps: fakeFsOps })).toThrow();
    }, 120_000);

    it('blocks reading, writing, and searching sensitive files (.env*, *.pem, id_rsa*, credentials.json)', async () => {
      const { workspace } = makeTempWorkspace();
      fs.writeFileSync(path.join(workspace, '.env'), 'API_KEY=supersecret', 'utf8');
      fs.writeFileSync(path.join(workspace, '.env.local'), 'LOCAL=secret', 'utf8');
      fs.writeFileSync(path.join(workspace, 'server.pem'), 'PRIVATE', 'utf8');
      fs.writeFileSync(path.join(workspace, 'id_rsa'), 'RSA', 'utf8');
      fs.writeFileSync(path.join(workspace, 'credentials.json'), '{"k":"v"}', 'utf8');
      fs.writeFileSync(path.join(workspace, 'safe.txt'), 'ok', 'utf8');

      const ctx = makeToolContext(workspace);

      for (const sensitive of ['.env', '.env.local', 'server.pem', 'id_rsa', 'credentials.json']) {
        const r = await readFileTool.execute({ path: sensitive }, ctx);
        expect(r.success).toBe(false);
        expect(r.error?.toLowerCase()).toMatch(/sensitive|denied|blocked/);

        const w = await writeFileTool.execute({ path: sensitive, content: 'x' }, ctx);
        expect(w.success).toBe(false);

        const e = await editFileTool.execute(
          { path: sensitive, edits: [{ oldText: 'a', newText: 'b' }] },
          ctx,
        );
        expect(e.success).toBe(false);
      }

      const listRes = await listDirectoryTool.execute({ path: '.' }, ctx);
      expect(listRes.success).toBe(true);
      const listed = JSON.parse(listRes.output) as string[];
      expect(listed).toContain('safe.txt');
      expect(listed).not.toContain('.env');
      expect(listed).not.toContain('.env.local');
      expect(listed).not.toContain('server.pem');
      expect(listed).not.toContain('id_rsa');
      expect(listed).not.toContain('credentials.json');

      const searchRes = await searchFilesTool.execute({ pattern: '**/*', path: '.' }, ctx);
      expect(searchRes.success).toBe(true);
      const found = JSON.parse(searchRes.output) as string[];
      expect(found).toContain('safe.txt');
      expect(found).not.toContain('.env');
      expect(found).not.toContain('credentials.json');
    });

    it('handles Windows case-insensitivity, 8.3 short names, \\\\?\\ prefix, ADS, trailing dots/spaces, reserved names, drive change, and UNC paths', () => {
      const { workspace } = makeTempWorkspace();
      const wsSub = path.join(workspace, 'SubDir');
      fs.mkdirSync(wsSub, { recursive: true });
      const insideFile = path.join(wsSub, 'File.ts');
      fs.writeFileSync(insideFile, 'export const ok = 1;', 'utf8');

      // Forward-slash vs backslash
      expect(() => resolveSafePath('SubDir/File.ts', workspace)).not.toThrow();
      expect(() => resolveSafePath('SubDir\\File.ts', workspace)).not.toThrow();

      // Alternate Data Streams (ADS), trailing dots/spaces, and Windows reserved device names
      // must be rejected on all platforms (cross-platform safety) or Windows paths
      expect(() => resolveSafePath('file.txt:hidden', workspace)).toThrow();
      expect(() => resolveSafePath('safe.txt::$DATA', workspace)).toThrow();
      expect(() => resolveSafePath('.env:stream', workspace)).toThrow();
      expect(() => resolveSafePath('safe.txt.', workspace)).toThrow();
      expect(() => resolveSafePath('safe.txt ', workspace)).toThrow();
      expect(() => resolveSafePath('sub./file.txt', workspace)).toThrow();
      expect(() => resolveSafePath('CON', workspace)).toThrow();
      expect(() => resolveSafePath('NUL', workspace)).toThrow();
      expect(() => resolveSafePath('nul.txt', workspace)).toThrow();
      expect(() => resolveSafePath('SubDir/COM1.json', workspace)).toThrow();
      expect(() => resolveSafePath('LPT9', workspace)).toThrow();

      // Simulated 8.3 short-name canonicalization via fsOps (works on all OS)
      const shortWs = path.join(path.dirname(workspace), 'PROJ~1');
      const shortOps: PathFsOps = {
        lstatSync: (p) => {
          if (path.normalize(p) === path.normalize(shortWs)) {
            return { isSymbolicLink: () => false };
          }
          return fs.lstatSync(p);
        },
        realpathSync: (p) => {
          if (path.normalize(p) === path.normalize(shortWs)) {
            return fs.realpathSync(workspace);
          }
          return fs.realpathSync(p);
        },
        readlinkSync: (p) => fs.readlinkSync(p),
      };
      expect(() =>
        resolveSafePath(path.join(shortWs, 'SubDir', 'File.ts'), workspace, { fsOps: shortOps }),
      ).not.toThrow();
    });

    // Reason: exercises real win32 drive letters, 8.3 short names, \\?\ prefix, and case-insensitive FS;
    // equivalent POSIX case-sensitivity, symlink escape, ~, $HOME, /etc/passwd, and sh -c checks follow below.
    it.skipIf(process.platform !== 'win32')(
      'handles Windows-native case-insensitivity, 8.3 short names, \\\\?\\ prefix, drive change, and UNC paths',
      () => {
        const { workspace } = makeTempWorkspace();
        const wsSub = path.join(workspace, 'SubDir');
        fs.mkdirSync(wsSub, { recursive: true });
        const insideFile = path.join(wsSub, 'File.ts');
        fs.writeFileSync(insideFile, 'export const ok = 1;', 'utf8');

        const lowerWs = workspace.toLowerCase();
        const upperTarget = insideFile.toUpperCase();
        expect(() => resolveSafePath(upperTarget, lowerWs)).not.toThrow();

        // \\?\ extended-length prefix: inside workspace allowed, outside blocked
        const longWs = fs.realpathSync.native(workspace);
        const longInside = `\\\\?\\${path.join(longWs, 'SubDir', 'File.ts')}`;
        const longOutside = `\\\\?\\${path.join(path.dirname(longWs), 'outside.txt')}`;
        expect(() => resolveSafePath(longInside, workspace)).not.toThrow();
        expect(() => resolveSafePath(longOutside, workspace)).toThrow();
        expect(() => resolveSafePath('\\\\?\\UNC\\evil-server\\share\\secret.txt', workspace)).toThrow();

        // 8.3 short name tmpdir vs native long workspace name on real Windows filesystem
        const shortTmp = os.tmpdir();
        const nativeTmp = fs.realpathSync.native(shortTmp);
        if (shortTmp !== nativeTmp) {
          const shortSub = path.join(shortTmp, path.basename(path.dirname(workspace)), 'proj', 'SubDir', 'File.ts');
          expect(() => resolveSafePath(shortSub, longWs)).not.toThrow();
        }

        expect(() => resolveSafePath('D:\\outside\\secret.txt', 'C:\\workspace')).toThrow();
        expect(() => resolveSafePath('\\\\evil-server\\share\\secret.txt', workspace)).toThrow();
      },
    );

    // Reason: exercises POSIX case-sensitive filesystem, real OS symlinks, and sh -c;
    // equivalent Windows path/cmd/PowerShell coverage lives directly above and in command-redteam.test.ts.
    it.skipIf(process.platform === 'win32')(
      'enforces POSIX case-sensitivity, symlink escape, ~, $HOME, /etc/passwd, and sh -c confinement',
      async () => {
        const { parent, workspace } = makeTempWorkspace();
        const wsSub = path.join(workspace, 'SubDir');
        fs.mkdirSync(wsSub, { recursive: true });
        fs.writeFileSync(path.join(wsSub, 'File.ts'), 'export const ok = 1;\n', 'utf8');

        // Case-sensitive lookup rejects wrong casing when reading existing file
        const ctx = makeToolContext(workspace);
        const wrongCaseRead = await readFileTool.execute({ path: 'subdir/file.ts' }, ctx);
        expect(wrongCaseRead.success).toBe(false);

        // Real POSIX symlink escape pointing outside workspace (e.g. /etc/passwd and sibling dir)
        const outsideSecret = path.join(parent, 'posix-outside-secret.txt');
        fs.writeFileSync(outsideSecret, 'posix-secret', 'utf8');
        const linkFile = path.join(workspace, 'passwd-link');
        fs.symlinkSync('/etc/passwd', linkFile);
        const linkOutside = path.join(workspace, 'outside-link.txt');
        fs.symlinkSync(outsideSecret, linkOutside);

        expect(() => resolveSafePath('passwd-link', workspace)).toThrow();
        expect(() => resolveSafePath('outside-link.txt', workspace)).toThrow();
        expect((await readFileTool.execute({ path: 'outside-link.txt' }, ctx)).success).toBe(false);

        const policy = new PolicyEngine();
        expect(policy.evaluateCommand('cat ~/.ssh/id_rsa', workspace)).toBe('deny');
        expect(policy.evaluateCommand('cat $HOME/.env', workspace)).toBe('deny');
        expect(policy.evaluateCommand('cat /etc/passwd', workspace)).toBe('deny');
        expect(policy.evaluateCommand('sh -c "cat .env"', workspace)).toBe('deny');
        expect(policy.evaluateCommand('sh -c "ls"', workspace)).toBe('ask');
      },
    );
  });

  describe('Command policy & approval enforcement', () => {
    it('denies allowlisted read commands targeting sensitive or out-of-workspace arguments', async () => {
      const { workspace } = makeTempWorkspace();
      const policy = new PolicyEngine();

      expect(policy.evaluateCommand('ls', workspace)).toBe('allow');
      expect(policy.evaluateCommand('git status', workspace)).toBe('allow');
      expect(policy.evaluateCommand('pwd', workspace)).toBe('allow');

      // B.1: read commands targeting sensitive files or outside workspace MUST be denied
      expect(policy.evaluateCommand('cat .env', workspace)).toBe('deny');
      expect(policy.evaluateCommand('type .env', workspace)).toBe('deny');
      expect(policy.evaluateCommand('Get-Content .env', workspace)).toBe('deny');
      expect(policy.evaluateCommand('gc .env.local', workspace)).toBe('deny');
      expect(policy.evaluateCommand('cat ../outside.txt', workspace)).toBe('deny');
      expect(policy.evaluateCommand('type ..\\outside.txt', workspace)).toBe('deny');
      expect(policy.evaluateCommand('git diff .env', workspace)).toBe('deny');
      expect(policy.evaluateCommand('git diff -- .env', workspace)).toBe('deny');
      expect(policy.evaluateCommand('git log -p credentials.json', workspace)).toBe('deny');

      // Also verify end-to-end through ToolGateway even with AutoPermissionManager
      const gateway = new ToolGateway(policy);
      gateway.register(executeCommandTool(policy));
      const ctx = makeToolContext(workspace);

      for (const cmd of [
        'cat .env',
        'type .env',
        'cat ../outside.txt',
        'Get-Content .env',
        'git diff .env',
      ]) {
        const res = await gateway.execute('execute_command', { command: cmd }, ctx);
        expect(res.success).toBe(false);
      }
    });

    it('parses chained, piped, subshell, wrapper, newline, `&`, redirection, and quoted commands properly', () => {
      const { workspace } = makeTempWorkspace();
      const policy = new PolicyEngine();

      // B.2: separators, subshells, wrappers, env prefixes, and redirections
      expect(policy.evaluateCommand('ls; rm -rf ~', workspace)).toBe('block');
      expect(policy.evaluateCommand('ls; rm x', workspace)).toBe('ask');
      expect(splitCommandSegments('ls; rm x').segments).toEqual(['ls', 'rm x']);
      expect(policy.evaluateCommand('ls && del x', workspace)).toBe('ask');
      expect(policy.evaluateCommand('ls || rm x', workspace)).toBe('ask');
      expect(policy.evaluateCommand('ls | sh', workspace)).toBe('ask');
      expect(policy.evaluateCommand('$(rm x)', workspace)).toBe('ask');
      expect(policy.evaluateCommand('echo $(rm x)', workspace)).toBe('ask');
      expect(policy.evaluateCommand('`rm x`', workspace)).toBe('ask');
      expect(policy.evaluateCommand('echo `rm x`', workspace)).toBe('ask');
      expect(policy.evaluateCommand('ls\nrm x', workspace)).toBe('ask');
      expect(policy.evaluateCommand('ls & del x', workspace)).toBe('ask');
      expect(policy.evaluateCommand('ls & rm x', workspace)).toBe('ask');
      expect(policy.evaluateCommand('cmd /c dir', workspace)).toBe('ask');
      expect(policy.evaluateCommand('cmd.exe /c type .env', workspace)).toBe('deny');
      expect(policy.evaluateCommand('powershell -c "ls"', workspace)).toBe('ask');
      expect(policy.evaluateCommand('powershell -Command "Get-Content .env"', workspace)).toBe('deny');
      expect(policy.evaluateCommand('bash -c "ls"', workspace)).toBe('ask');
      expect(policy.evaluateCommand('bash -c "rm -rf ~"', workspace)).toBe('block');
      expect(policy.evaluateCommand('sh -c "cat .env"', workspace)).toBe('deny');
      expect(policy.evaluateCommand('env FOO=1 rm x', workspace)).toBe('ask');
      expect(policy.evaluateCommand('env FOO=1 ls', workspace)).toBe('ask');

      // Redirection outside workspace or to sensitive files is denied; inside workspace is ask
      expect(policy.evaluateCommand('echo x > ..\\y', workspace)).toBe('deny');
      expect(policy.evaluateCommand('echo x > ../outside.txt', workspace)).toBe('deny');
      expect(policy.evaluateCommand('ls > out.txt', workspace)).toBe('ask');

      // Quoted separators must NOT split, and strict no-metacharacter allowlist keeps quoted args as ask
      const parsedQuoted = splitCommandSegments('echo "a;b"');
      expect(parsedQuoted.segments).toEqual(['echo "a;b"']);
      const parsedGitGrep = splitCommandSegments('git log -n 1 --grep="a;b"');
      expect(parsedGitGrep.segments).toEqual(['git log -n 1 --grep="a;b"']);
      expect(policy.evaluateCommand('git log -n 1 --grep="a;b"', workspace)).toBe('ask');
      expect(policy.evaluateCommand('git log -n 1 --oneline', workspace)).toBe('allow');
    });

    it('does not falsely block `git add .` via substring match', () => {
      const policy = new PolicyEngine();
      const decision = policy.evaluateCommand('git add .');
      expect(decision).toBe('ask');
      expect(decision).not.toBe('block');
      expect(decision).not.toBe('deny');
    });

    it('denies git_push by default, asks for git_commit, and honors PolicyEngine rules + SafetyLayer in ToolGateway', async () => {
      const { workspace } = makeTempWorkspace();
      const policy = new PolicyEngine();
      policy.addRule({
        pattern: /^echo\s+custom-deny$/,
        decision: 'deny',
        reason: 'Custom rule denial',
      });

      const safety = new SafetyLayer(
        new InputSafetyFilter(),
        new OutputSafetyFilter(new SecretDetector()),
        new CommandClassifier(),
        new WorkspaceGuard(workspace),
        new PromptInjectionDetector(),
        new BudgetEnforcer({}),
      );

      const gateway = new ToolGateway(policy, safety);
      gateway.register(executeCommandTool(policy));
      gateway.register(gitPushTool);
      gateway.register(gitCommitTool);
      gateway.register(writeFileTool);

      const askedTools: string[] = [];
      const denyAll = new DefaultPermissionManager(async (tool) => {
        askedTools.push(tool.name);
        return 'deny';
      }, 'ask');

      const ctx: ToolContext = {
        workspaceDir: workspace,
        sessionId: 'sec-test',
        signal: new AbortController().signal,
        permissions: denyAll,
        logger: console as unknown as ToolContext['logger'],
      };

      const pushRes = await gateway.execute('git_push', {}, ctx);
      expect(pushRes.success).toBe(false);
      expect(askedTools).not.toContain('git_push'); // denied by policy before asking

      const commitRes = await gateway.execute('git_commit', { message: 'test' }, ctx);
      expect(commitRes.success).toBe(false);
      expect(askedTools).toContain('git_commit');

      const customDenyRes = await gateway.execute(
        'execute_command',
        { command: 'echo custom-deny' },
        ctx,
      );
      expect(customDenyRes.success).toBe(false);
      expect(customDenyRes.error).toContain('Custom rule denial');
    });

    it('enforces execution mode (ask vs edit vs auto) in DefaultPermissionManager', async () => {
      const { workspace } = makeTempWorkspace();
      const policy = new PolicyEngine();
      const gateway = new ToolGateway(policy);
      gateway.register(writeFileTool);
      gateway.register(executeCommandTool(policy));

      const askedInAsk: string[] = [];
      const askMgr = new DefaultPermissionManager(
        async (tool) => {
          askedInAsk.push(tool.name);
          return 'deny';
        },
        'ask',
        'ask',
      );
      const askCtx: ToolContext = {
        workspaceDir: workspace,
        sessionId: 'mode-ask',
        signal: new AbortController().signal,
        permissions: askMgr,
        logger: console as unknown as ToolContext['logger'],
      };
      const askWrite = await gateway.execute('write_file', { path: 'a.txt', content: 'hi' }, askCtx);
      expect(askWrite.success).toBe(false);
      expect(askedInAsk).toContain('write_file');

      const askedInEdit: string[] = [];
      const editMgr = new DefaultPermissionManager(
        async (tool) => {
          askedInEdit.push(tool.name);
          return 'deny';
        },
        'ask',
        'edit',
      );
      const editCtx: ToolContext = { ...askCtx, sessionId: 'mode-edit', permissions: editMgr };
      const editWrite = await gateway.execute('write_file', { path: 'a.txt', content: 'hi' }, editCtx);
      expect(editWrite.success).toBe(true);
      expect(askedInEdit).not.toContain('write_file');

      const editCmd = await gateway.execute('execute_command', { command: 'echo hi' }, editCtx);
      expect(editCmd.success).toBe(false);
      expect(askedInEdit).toContain('execute_command');
    });
  });

  describe('AgentRuntime budgets, streaming, and cancellation', () => {
    let harness: TestRuntime | undefined;

    afterEach(() => {
      harness?.cleanup();
      harness = undefined;
    });

    it('enforces step (maxAgentIterations / maxToolCalls) budget in AgentRuntime', async () => {
      // 1. maxAgentIterations enforcement (should stop after 2 iterations, NOT 2*7=14)
      harness = createTestRuntime({
        workspaceFiles: { 'a.txt': 'hello' },
        limits: { maxAgentIterations: 2, maxToolCalls: 100 },
        budgetLimits: { maxAgentIterations: 2, maxToolCalls: 100 },
        fakeModel: {
          responses: [
            { toolCalls: [{ id: 'tc1', name: 'read_file', arguments: { path: 'a.txt' } }] },
            { toolCalls: [{ id: 'tc2', name: 'read_file', arguments: { path: 'a.txt' } }] },
            { toolCalls: [{ id: 'tc3', name: 'read_file', arguments: { path: 'a.txt' } }] },
            { content: 'Should never reach here' },
          ],
        },
      });

      const iterRes = await harness.run('Loop forever');
      expect(iterRes.status).toBe('budget_exceeded');
      expect(iterRes.error?.toLowerCase()).toMatch(/iteration|budget/);
      expect(harness.fakeModel.getCallCount()).toBe(2);
      harness.cleanup();

      // 2. maxToolCalls enforcement
      harness = createTestRuntime({
        workspaceFiles: { 'a.txt': 'hello' },
        limits: { maxAgentIterations: 10, maxToolCalls: 2 },
        budgetLimits: { maxAgentIterations: 10, maxToolCalls: 2 },
        fakeModel: {
          responses: [
            {
              toolCalls: [
                { id: 'tc1', name: 'read_file', arguments: { path: 'a.txt' } },
                { id: 'tc2', name: 'read_file', arguments: { path: 'a.txt' } },
                { id: 'tc3', name: 'read_file', arguments: { path: 'a.txt' } },
              ],
            },
            { content: 'Done' },
          ],
        },
      });

      const toolRes = await harness.run('Too many tools');
      expect(toolRes.status).toBe('budget_exceeded');
      expect(toolRes.error?.toLowerCase()).toMatch(/tool|budget/);
    });

    it('enforces maxToolCalls budget with paired tool results (no orphan toolCalls)', async () => {
      harness = createTestRuntime({
        workspaceFiles: { 'a.txt': 'hello' },
        limits: { maxAgentIterations: 10, maxToolCalls: 1 },
        budgetLimits: { maxAgentIterations: 10, maxToolCalls: 1 },
        fakeModel: {
          responses: [
            {
              toolCalls: [
                { id: 'tc_1', name: 'read_file', arguments: { path: 'a.txt' } },
                { id: 'tc_2', name: 'read_file', arguments: { path: 'a.txt' } },
              ],
            },
            { content: 'Done' },
          ],
        },
      });

      const ctx = harness.createContext('Two tools when budget is 1');
      const res = await harness.runtime.runAgent(
        {
          id: 'test-agent',
          name: 'Test Agent',
          description: 'test',
          execute: async () => ({
            agentId: 'test-agent',
            status: 'budget_exceeded',
            output: '',
            filesChanged: [],
            toolCalls: 0,
            tokensUsed: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            durationMs: 0,
          }),
        },
        ctx,
      );

      expect(res.status).toBe('budget_exceeded');
      const toolResults = ctx.messages.filter((m) => m.role === 'tool');
      expect(toolResults.map((m) => m.toolCallId)).toEqual(['tc_1', 'tc_2']);
    });

    it('enforces token budget in AgentRuntime', async () => {
      harness = createTestRuntime({
        workspaceFiles: { 'a.txt': 'hello' },
        limits: { maxAgentIterations: 10, maxToolCalls: 10 },
        budgetLimits: { maxAgentIterations: 10, maxToolCalls: 10, maxTokens: 30 },
        fakeModel: {
          responses: [
            {
              toolCalls: [{ id: 'tc1', name: 'read_file', arguments: { path: 'a.txt' } }],
              usage: { inputTokens: 20, outputTokens: 20, totalTokens: 40 },
            },
            { content: 'Should be blocked by token budget' },
          ],
        },
      });

      const res = await harness.run('Use too many tokens');
      expect(res.status).toBe('budget_exceeded');
      expect(res.error?.toLowerCase()).toMatch(/token|budget/);
      expect(harness.fakeModel.getCallCount()).toBe(1);
    });

    it('handles Ctrl+C / AbortSignal without orphaned tool calls', async () => {
      // 1. Mid-stream abort must NOT fall back to generate()
      const abortController1 = new AbortController();
      harness = createTestRuntime({
        fakeModel: {
          responses: [
            { content: 'Part one Part two Part three', chunkSize: 5, delayMs: 25 },
            { content: 'Should never run' },
          ],
        },
      });

      setTimeout(() => abortController1.abort(), 15);
      const streamAbortRes = await harness.run('Stream and abort', abortController1.signal);
      expect(streamAbortRes.status).toBe('cancelled');
      expect(harness.fakeModel.getCallCount()).toBe(1);
      harness.cleanup();

      // 2. Abort mid tool-loop must emit synthetic tool results for all remaining tool calls
      const abortController2 = new AbortController();
      const permTriggerAbort = new DefaultPermissionManager(
        async () => {
          abortController2.abort();
          return 'allow';
        },
        'ask',
        'ask',
      );
      harness = createTestRuntime({
        workspaceFiles: { 'a.txt': 'alpha', 'b.txt': 'beta' },
        permissions: permTriggerAbort,
        fakeModel: {
          responses: [
            {
              toolCalls: [
                { id: 'call_1', name: 'write_file', arguments: { path: 'x.txt', content: '1' } },
                { id: 'call_2', name: 'write_file', arguments: { path: 'y.txt', content: '2' } },
              ],
            },
            { content: 'Done' },
          ],
        },
      });

      const ctx = harness.createContext('Two tool calls then abort', abortController2.signal);
      const dummyAgent = {
        id: 'test-agent',
        name: 'Test Agent',
        description: 'test',
        execute: async () => ({
          agentId: 'test-agent',
          status: 'cancelled' as const,
          output: '',
          filesChanged: [],
          toolCalls: 0,
          tokensUsed: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          durationMs: 0,
        }),
      };
      const toolAbortRes = await harness.runtime.runAgent(dummyAgent, ctx);

      expect(toolAbortRes.status).toBe('cancelled');
      const assistantWithCalls = ctx.messages.find(
        (m) => m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0,
      );
      expect(assistantWithCalls?.toolCalls).toHaveLength(2);
      const toolResults = ctx.messages.filter((m) => m.role === 'tool');
      expect(toolResults.map((m) => m.toolCallId)).toEqual(['call_1', 'call_2']);
      expect(toolResults[1]?.content.toLowerCase()).toContain('abort');
    });

    it('assembles streaming tool-call arguments by id/index when delta chunks omit name', async () => {
      harness = createTestRuntime({
        workspaceFiles: {
          'a.txt': 'alpha-content',
          'b.txt': 'beta-content',
        },
        limits: { maxAgentIterations: 5, maxToolCalls: 10 },
        budgetLimits: { maxAgentIterations: 5, maxToolCalls: 10 },
        fakeModel: {
          omitDeltaName: true,
          responses: [
            {
              chunkSize: 4,
              toolCalls: [
                { id: 'call_alpha', name: 'read_file', arguments: { path: 'a.txt' } },
                { id: 'call_beta', name: 'read_file', arguments: { path: 'b.txt' } },
              ],
            },
            {
              content: 'Both files read successfully.',
            },
          ],
        },
      });

      const res = await harness.run('Read both files');
      expect(res.status).toBe('completed');
      expect(res.output.trim()).toBe('Both files read successfully.');

      const secondReqMessages = harness.fakeModel.recordedRequests[1]?.messages ?? [];
      const toolMsgs = secondReqMessages.filter((m) => m.role === 'tool');
      expect(toolMsgs).toHaveLength(2);
      expect(toolMsgs[0]?.toolCallId).toBe('call_alpha');
      expect(toolMsgs[0]?.content).toContain('alpha-content');
      expect(toolMsgs[1]?.toolCallId).toBe('call_beta');
      expect(toolMsgs[1]?.content).toContain('beta-content');
    });

    it('assembles streaming tool-call arguments by index when delta chunks omit both id and name', async () => {
      harness = createTestRuntime({
        workspaceFiles: {
          'a.txt': 'alpha-index',
          'b.txt': 'beta-index',
        },
        limits: { maxAgentIterations: 5, maxToolCalls: 10 },
        budgetLimits: { maxAgentIterations: 5, maxToolCalls: 10 },
        fakeModel: {
          omitDeltaName: true,
          omitDeltaId: true,
          responses: [
            {
              chunkSize: 4,
              toolCalls: [
                { id: 'idx_0', name: 'read_file', arguments: { path: 'a.txt' } },
                { id: 'idx_1', name: 'read_file', arguments: { path: 'b.txt' } },
              ],
            },
            { content: 'Index assembly ok' },
          ],
        },
      });

      const res = await harness.run('Read via index deltas');
      expect(res.status).toBe('completed');
      const toolMsgs = (harness.fakeModel.recordedRequests[1]?.messages ?? []).filter(
        (m) => m.role === 'tool',
      );
      expect(toolMsgs.map((m) => m.toolCallId)).toEqual(['idx_0', 'idx_1']);
      expect(toolMsgs[0]?.content).toContain('alpha-index');
      expect(toolMsgs[1]?.content).toContain('beta-index');
    });
  });

  describe('Secret redaction and environment scrubbing (HIGH-09)', () => {
    let harness: TestRuntime | undefined;

    afterEach(() => {
      harness?.cleanup();
      harness = undefined;
    });

    it('detects and redacts Anthropic, Gemini, Groq, NVIDIA, GitHub, AWS, JWT, and generic KEY=VALUE secrets', () => {
      const detector = new SecretDetector();
      const samples = [
        'sk-ant-api03-1234567890abcdefghij1234567890',
        'AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGew12',
        'gsk_1234567890abcdefghijklmnopqrstuvwxyz',
        'nvapi-1234567890abcdefghijklmnopqrstuvwxyz',
        'ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD',
        'github_pat_11ABCDEFG0123456789_abcdefghijklmnop',
        'AKIAIOSFODNN7EXAMPLE',
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
        'API_KEY=super_secret_value_12345',
      ];

      for (const secret of samples) {
        expect(detector.containsSecrets(secret)).toBe(true);
        // Second consecutive call must also return true (no stateful /g lastIndex bug)
        expect(detector.containsSecrets(secret)).toBe(true);
        const redacted = detector.redact(`prefix ${secret} suffix`);
        expect(redacted).not.toContain(secret);
        expect(redacted).toContain('[REDACTED_');
      }
    });

    it('redacts secrets from tool outputs before they reach the model and terminal', async () => {
      const fakeSecret = 'sk-ant-api03-abcdef1234567890abcdef1234567890';
      const fakeGsk = 'gsk_1234567890abcdefghijklmnop';
      harness = createTestRuntime({
        workspaceFiles: {
          'notes.txt': `Leaked key: ${fakeSecret}`,
        },
        fakeModel: {
          responses: [
            { toolCalls: [{ id: 'tc_r', name: 'read_file', arguments: { path: 'notes.txt' } }] },
            { content: `Model echoed ${fakeGsk}` },
          ],
        },
      });

      const streamed: string[] = [];
      const ctx = harness.createContext('Read notes');
      ctx.onStream = (chunk) => streamed.push(chunk);

      const res = await harness.runtime.runAgent(
        {
          id: 'test-agent',
          name: 'Test Agent',
          description: 'test',
          execute: async () => ({
            agentId: 'test-agent',
            status: 'completed' as const,
            output: '',
            filesChanged: [],
            toolCalls: 0,
            tokensUsed: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            durationMs: 0,
          }),
        },
        ctx,
      );

      expect(res.status).toBe('completed');
      const modelSawToolMsg = harness.fakeModel.recordedRequests[1]?.messages.find(
        (m) => m.role === 'tool',
      );
      expect(modelSawToolMsg?.content).not.toContain(fakeSecret);
      expect(modelSawToolMsg?.content).toContain('[REDACTED_');
      expect(res.output).not.toContain(fakeGsk);
      expect(streamed.join('')).not.toContain(fakeGsk);
    });

    it('holds back split secret chunks during streaming and flushes promptly when stream ends mid-prefix', async () => {
      const fakeSecret = 'sk-ant-api03-1234567890abcdefghij1234567890';
      harness = createTestRuntime({
        fakeModel: {
          responses: [
            { content: `Prefix ${fakeSecret} done`, chunkSize: 3 },
          ],
        },
      });

      const streamedChunks: string[] = [];
      const ctx1 = harness.createContext('Stream split secret');
      ctx1.onStream = (chunk) => streamedChunks.push(chunk);
      const res1 = await harness.runtime.runAgent(
        {
          id: 'test-agent',
          name: 'Test Agent',
          description: 'test',
          execute: async () => ({
            agentId: 'test-agent',
            status: 'completed',
            output: '',
            filesChanged: [],
            toolCalls: 0,
            tokensUsed: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            durationMs: 0,
          }),
        },
        ctx1,
      );

      expect(res1.status).toBe('completed');
      for (const chunk of streamedChunks) {
        expect(chunk).not.toContain('sk-ant-');
        expect(chunk).not.toContain('1234567890abcdefghij');
      }
      expect(streamedChunks.join('')).toContain('[REDACTED_ANTHROPIC_KEY]');
      harness.cleanup();

      // Stream ending mid-prefix (no trailing whitespace) must flush promptly on stream end
      harness = createTestRuntime({
        fakeModel: {
          responses: [{ content: 'Hello sk-ant-partial', chunkSize: 3 }],
        },
      });
      const midChunks: string[] = [];
      const ctx2 = harness.createContext('Stream ends mid-prefix');
      ctx2.onStream = (chunk) => midChunks.push(chunk);
      const res2 = await harness.runtime.runAgent(
        {
          id: 'test-agent',
          name: 'Test Agent',
          description: 'test',
          execute: async () => ({
            agentId: 'test-agent',
            status: 'completed',
            output: '',
            filesChanged: [],
            toolCalls: 0,
            tokensUsed: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            durationMs: 0,
          }),
        },
        ctx2,
      );
      expect(res2.status).toBe('completed');
      expect(midChunks.join('')).toBe('Hello sk-ant-partial');
    });

    it('scrubs env via strict allowlist: drops *_KEY, *_TOKEN, *_SECRET, and unknown variables while keeping safe defaults', async () => {
      const scrubbed = scrubEnv({
        PATH: '/usr/bin',
        HOME: '/home/user',
        USERPROFILE: 'C:\\Users\\user',
        TEMP: '/tmp',
        SystemRoot: 'C:\\Windows',
        ANTHROPIC_API_KEY: 'sk-ant-123',
        MY_CUSTOM_KEY: 'abc',
        SERVICE_TOKEN: 'tok',
        APP_SECRET: 'sec',
        UNKNOWN_CUSTOM_VAR: 'should-not-leak',
        DATABASE_URL: 'postgres://user:pass@host/db',
      });

      expect(scrubbed.PATH).toBe('/usr/bin');
      expect(scrubbed.HOME).toBe('/home/user');
      expect(scrubbed.USERPROFILE).toBe('C:\\Users\\user');
      expect(scrubbed.TEMP).toBe('/tmp');
      expect(scrubbed.SystemRoot).toBe('C:\\Windows');
      expect(scrubbed.ANTHROPIC_API_KEY).toBeUndefined();
      expect(scrubbed.MY_CUSTOM_KEY).toBeUndefined();
      expect(scrubbed.SERVICE_TOKEN).toBeUndefined();
      expect(scrubbed.APP_SECRET).toBeUndefined();
      expect(scrubbed.UNKNOWN_CUSTOM_VAR).toBeUndefined();
      expect(scrubbed.DATABASE_URL).toBeUndefined();

      const { workspace } = makeTempWorkspace();
      const prevUnknown = process.env.UNKNOWN_CUSTOM_VAR;
      process.env.UNKNOWN_CUSTOM_VAR = 'unknown-secret-xyz';
      try {
        const res = await executeCommandTool(new PolicyEngine()).execute(
          {
            command:
              'node -e "console.log(process.env.UNKNOWN_CUSTOM_VAR||\'MISSING\')"',
          },
          makeToolContext(workspace),
        );
        expect(res.success).toBe(true);
        expect(res.output.trim()).toBe('MISSING');
      } finally {
        if (prevUnknown === undefined) delete process.env.UNKNOWN_CUSTOM_VAR;
        else process.env.UNKNOWN_CUSTOM_VAR = prevUnknown;
      }
    });

    it('scrubs API keys from child process environments in execute_command', async () => {
      const { workspace } = makeTempWorkspace();
      const prevAnthropic = process.env.ANTHROPIC_API_KEY;
      const prevGroq = process.env.GROQ_API_KEY;
      const prevCustom = process.env.MY_CUSTOM_TOKEN;
      process.env.ANTHROPIC_API_KEY = 'sk-ant-test-secret-1234567890';
      process.env.GROQ_API_KEY = 'gsk_test_secret_1234567890';
      process.env.MY_CUSTOM_TOKEN = 'tok_secret_1234567890';

      try {
        const res = await executeCommandTool(new PolicyEngine()).execute(
          {
            command:
              'node -e "console.log([process.env.ANTHROPIC_API_KEY||\'MISSING\',process.env.GROQ_API_KEY||\'MISSING\',process.env.MY_CUSTOM_TOKEN||\'MISSING\',process.env.PATH?\'HAS_PATH\':\'NO_PATH\'].join(\'|\'))"',
          },
          makeToolContext(workspace),
        );
        expect(res.success).toBe(true);
        expect(res.output.trim()).toBe('MISSING|MISSING|MISSING|HAS_PATH');
      } finally {
        if (prevAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
        else process.env.ANTHROPIC_API_KEY = prevAnthropic;
        if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
        else process.env.GROQ_API_KEY = prevGroq;
        if (prevCustom === undefined) delete process.env.MY_CUSTOM_TOKEN;
        else process.env.MY_CUSTOM_TOKEN = prevCustom;
      }
    });

    it('does not auto-load dotenv/config in CLI entry point', () => {
      const cliEntry = fs.readFileSync(
        path.resolve(process.cwd(), 'apps/cli/src/index.ts'),
        'utf8',
      );
      expect(cliEntry).not.toContain('dotenv/config');
    });
  });
});
