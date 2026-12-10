import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AutoPermissionManager,
  editFileTool,
  isPathWithinWorkspace,
  listDirectoryTool,
  PathFsOps,
  readFileTool,
  resolveSafePath,
  searchFilesTool,
  ToolContext,
  writeFileTool,
} from '../../packages/tools/src/index.js';
import { WorkspaceGuard } from '../../packages/safety/src/index.js';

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
      fs.rmSync(dir, { recursive: true, force: true });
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
    });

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

    it('handles Windows case-insensitivity and rejects drive-letter / UNC escapes', () => {
      if (process.platform !== 'win32') return;
      const { workspace } = makeTempWorkspace();
      const lowerWs = workspace.toLowerCase();
      const upperTarget = path.join(workspace, 'SubDir', 'File.ts').toUpperCase();

      expect(() => resolveSafePath(upperTarget, lowerWs)).not.toThrow();
      expect(() => resolveSafePath('D:\\outside\\secret.txt', 'C:\\workspace')).toThrow();
      expect(() => resolveSafePath('\\\\evil-server\\share\\secret.txt', workspace)).toThrow();
    });
  });

  describe('Command policy & approval enforcement', () => {
    it.todo('blocks or requires approval for chained commands like `ls; rm -rf ~`');
    it.todo('does not falsely block `git add .` via substring match');
  });

  describe('AgentRuntime budgets, streaming, and cancellation', () => {
    it.todo('enforces step (maxAgentIterations / maxToolCalls) budget in AgentRuntime');
    it.todo('enforces token budget in AgentRuntime');
    it.todo('handles Ctrl+C / AbortSignal without orphaned tool calls');
    it.todo('assembles streaming tool-call arguments by id/index when delta chunks omit name');
  });
});
