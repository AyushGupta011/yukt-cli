import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import {
  ToolGateway,
  PolicyEngine,
  AutoPermissionManager,
  editFileTool,
  writeFileTool,
  executeCommandTool,
  searchCodeTool,
} from '@yukt/tools';
import { z } from 'zod';
import type { Tool, ToolContext } from '@yukt/tools';
import type { ToolResult, RiskLevel } from '@yukt/shared';

function makeContext(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    sessionId: 'test-session',
    workspaceDir: '/workspace',
    signal: new AbortController().signal,
    permissions: new AutoPermissionManager(),
    logger: console as unknown as ToolContext['logger'],
    ...overrides,
  };
}

function makeTool(
  name: string,
  risk: RiskLevel = 'safe',
  requiresApproval = false,
  executeImpl?: Tool['execute'],
  maxOutputBytes = 10000,
): Tool {
  return {
    name,
    description: `${name} tool`,
    inputSchema: z.object({ input: z.string() }),
    policy: {
      riskLevel: risk,
      requiresApproval,
      filesystemAccess: false,
      networkAccess: false,
      destructive: false,
      timeoutMs: 5000,
      maxOutputBytes,
    },
    execute:
      executeImpl ??
      vi.fn().mockResolvedValue({
        success: true,
        output: `${name} executed`,
        durationMs: 10,
      } satisfies ToolResult),
  };
}

describe('ToolGateway', () => {
  it('registers and lists tools', () => {
    const policyEngine = new PolicyEngine();
    const gateway = new ToolGateway(policyEngine);
    gateway.register(makeTool('read_file'));
    gateway.register(makeTool('write_file'));
    expect(gateway.list()).toHaveLength(2);
  });

  it('throws on duplicate registration', () => {
    const gateway = new ToolGateway(new PolicyEngine());
    gateway.register(makeTool('read_file'));
    expect(() => gateway.register(makeTool('read_file'))).toThrow('already registered');
  });

  it('denies unknown tools by default and executes allowed tools', async () => {
    const policyEngine = new PolicyEngine();
    const gateway = new ToolGateway(policyEngine);
    const tool = makeTool('echo');
    gateway.register(tool);

    const denied = await gateway.execute('echo', { input: 'hello' }, makeContext());
    expect(denied.success).toBe(false);
    expect(denied.error).toMatch(/deny|denied/i);

    policyEngine.addRule({
      tool: 'echo',
      pattern: '',
      decision: 'allow',
      reason: 'Explicitly allow test tool',
    });
    const result = await gateway.execute('echo', { input: 'hello' }, makeContext());
    expect(result.success).toBe(true);
    expect(result.output).toBe('echo executed');
  });

  it('returns error for unknown tool', async () => {
    const gateway = new ToolGateway(new PolicyEngine());
    const result = await gateway.execute('nonexistent', {}, makeContext());
    expect(result.success).toBe(false);
    expect(result.error).toContain('not found');
  });

  it('blocks tool with invalid input schema', async () => {
    const gateway = new ToolGateway(new PolicyEngine());
    gateway.register(makeTool('read_file'));
    // Pass wrong type for input field
    const result = await gateway.execute('read_file', { input: 42 }, makeContext());
    // Zod will throw a validation error
    expect(result.success).toBe(false);
  });
});

describe('AutoPermissionManager', () => {
  it('always allows', async () => {
    const mgr = new AutoPermissionManager();
    const action = await mgr.check(makeTool('echo', 'high', true), {});
    expect(action).toBe('allow');
  });
});

describe('edit_file and write_file (HIGH-05)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  function makeTempWorkspace(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-tools-test-'));
    tempDirs.push(dir);
    return dir;
  }

  it('edit_file enforces uniqueness and reports match count and line hints on 0 or >1 matches', async () => {
    const ws = makeTempWorkspace();
    const filePath = path.join(ws, 'dup.ts');
    await fsp.writeFile(
      filePath,
      ['const a = 1;', 'const target = "x";', 'const b = 2;', 'const target = "x";', 'const c = 3;'].join('\n'),
      'utf8',
    );
    const ctx = makeContext({ workspaceDir: ws });

    const missing = await editFileTool.execute(
      { path: 'dup.ts', edits: [{ oldText: 'not present', newText: 'y' }] },
      ctx,
    );
    expect(missing.success).toBe(false);
    expect(missing.error).toMatch(/0 matches|not found/i);

    const nonUnique = await editFileTool.execute(
      { path: 'dup.ts', edits: [{ oldText: 'const target = "x";', newText: 'const target = "y";' }] },
      ctx,
    );
    expect(nonUnique.success).toBe(false);
    expect(nonUnique.error).toContain('2');
    expect(nonUnique.error).toContain('2');
    expect(nonUnique.error).toContain('4');
  });

  it('edit_file performs $-safe replacement, atomic write, and returns a unified diff', async () => {
    const ws = makeTempWorkspace();
    const filePath = path.join(ws, 'price.ts');
    await fsp.writeFile(filePath, 'const label = "OLD";\nconst next = 2;\n', 'utf8');
    const ctx = makeContext({ workspaceDir: ws });

    const res = await editFileTool.execute(
      {
        path: 'price.ts',
        edits: [{ oldText: 'const label = "OLD";', newText: 'const label = "$& $1 $$ $\'";' }],
      },
      ctx,
    );

    expect(res.success).toBe(true);
    const updated = await fsp.readFile(filePath, 'utf8');
    expect(updated).toBe('const label = "$& $1 $$ $\'";\nconst next = 2;\n');
    expect(res.output).toContain('---');
    expect(res.output).toContain('+++');
    expect(res.output).toContain('@@');
    expect(res.output).toContain('-const label = "OLD";');
    expect(res.output).toContain('+const label = "$& $1 $$ $\'";');
  });

  it('edit_file matches LF oldText against CRLF files while preserving CRLF line endings', async () => {
    const ws = makeTempWorkspace();
    const filePath = path.join(ws, 'crlf.js');
    await fsp.writeFile(filePath, 'export function a() {\r\n  return 1;\r\n}\r\n', 'utf8');
    const ctx = makeContext({ workspaceDir: ws });

    const res = await editFileTool.execute(
      {
        path: 'crlf.js',
        edits: [
          {
            oldText: 'export function a() {\n  return 1;\n}',
            newText: 'export function a() {\n  return 2;\n}',
          },
        ],
      },
      ctx,
    );

    expect(res.success).toBe(true);
    expect(await fsp.readFile(filePath, 'utf8')).toBe('export function a() {\r\n  return 2;\r\n}\r\n');
  });

  it('edit_file rejects ambiguous LF oldText occurring twice in a CRLF file and leaves the file unchanged', async () => {
    const ws = makeTempWorkspace();
    const filePath = path.join(ws, 'crlf-dup.js');
    const original = 'function dup() {\r\n  return 1;\r\n}\r\n\r\nfunction dup() {\r\n  return 1;\r\n}\r\n';
    await fsp.writeFile(filePath, original, 'utf8');
    const ctx = makeContext({ workspaceDir: ws });

    const res = await editFileTool.execute(
      {
        path: 'crlf-dup.js',
        edits: [
          {
            oldText: 'function dup() {\n  return 1;\n}',
            newText: 'function dup() {\n  return 2;\n}',
          },
        ],
      },
      ctx,
    );

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/matched 2 times/i);
    expect(await fsp.readFile(filePath, 'utf8')).toBe(original);
  });

  it('edit_file writes $&, $1, and $$ literally when replacing LF oldText in a CRLF file and preserves CRLF', async () => {
    const ws = makeTempWorkspace();
    const filePath = path.join(ws, 'crlf-dollar.js');
    await fsp.writeFile(
      filePath,
      'const a = "OLD";\r\nconst b = "KEEP";\r\n',
      'utf8',
    );
    const ctx = makeContext({ workspaceDir: ws });

    const res = await editFileTool.execute(
      {
        path: 'crlf-dollar.js',
        edits: [
          {
            oldText: 'const a = "OLD";\nconst b = "KEEP";',
            newText: 'const a = "$& $1 $$";\nconst b = "KEEP";',
          },
        ],
      },
      ctx,
    );

    expect(res.success).toBe(true);
    expect(await fsp.readFile(filePath, 'utf8')).toBe(
      'const a = "$& $1 $$";\r\nconst b = "KEEP";\r\n',
    );
  });

  it('write_file returns diff/summary, refuses sensitive paths, and respects mustNotExist', async () => {
    const ws = makeTempWorkspace();
    const ctx = makeContext({ workspaceDir: ws });

    const sensitive = await writeFileTool.execute(
      { path: '.env.local', content: 'SECRET=123' },
      ctx,
    );
    expect(sensitive.success).toBe(false);
    expect(sensitive.error).toMatch(/sensitive/i);

    const created = await writeFileTool.execute(
      { path: 'hello.txt', content: 'line1\nline2\n', mustNotExist: true },
      ctx,
    );
    expect(created.success).toBe(true);
    expect(created.output).toContain('+line1');
    expect(created.output).toContain('hello.txt');

    const blocked = await writeFileTool.execute(
      { path: 'hello.txt', content: 'overwrite', mustNotExist: true },
      ctx,
    );
    expect(blocked.success).toBe(false);
    expect(blocked.error).toMatch(/exists/i);
    expect(await fsp.readFile(path.join(ws, 'hello.txt'), 'utf8')).toBe('line1\nline2\n');

    const updated = await writeFileTool.execute(
      { path: 'hello.txt', content: 'line1\nline2_changed\n' },
      ctx,
    );
    expect(updated.success).toBe(true);
    expect(updated.output).toContain('-line2');
    expect(updated.output).toContain('+line2_changed');
  });
});

describe('ToolGateway output truncation & error propagation (HIGH-06)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it('enforces ToolPolicy.maxOutputBytes with [truncated N bytes] marker', async () => {
    const policyEngine = new PolicyEngine();
    policyEngine.addRule({ tool: 'big_out', pattern: '', decision: 'allow', reason: 'test' });
    const gateway = new ToolGateway(policyEngine);
    const bigTool = makeTool(
      'big_out',
      'safe',
      false,
      async () => ({
        success: true,
        output: 'A'.repeat(250),
        durationMs: 1,
      }),
      80,
    );
    gateway.register(bigTool);

    const result = await gateway.execute('big_out', { input: 'go' }, makeContext());
    expect(result.success).toBe(true);
    expect(Buffer.byteLength(result.output, 'utf8')).toBeLessThanOrEqual(80);
    expect(result.output).toMatch(/\[truncated \d+ bytes\]/);
  });

  it('execute_command preserves both stdout and stderr along with exit-code error', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-cmd-err-'));
    tempDirs.push(ws);
    const policyEngine = new PolicyEngine();
    const tool = executeCommandTool(policyEngine);

    const res = await tool.execute(
      {
        command: `node -e "console.log('STDOUT_LINE'); console.error('STDERR_LINE'); process.exit(3);"`,
      },
      makeContext({ workspaceDir: ws }),
    );

    expect(res.success).toBe(false);
    expect(res.output).toContain('STDOUT_LINE');
    expect(res.output).toContain('STDERR_LINE');
    expect(res.error).toContain('3');
  });
});

describe('search_code without shell: true (MED-04)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  function makeTempWorkspace(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-search-code-'));
    tempDirs.push(dir);
    return dir;
  }

  it('finds literal/regex matches cross-platform, respects .gitignore and sensitive files, and blocks shell metacharacters', async () => {
    const ws = makeTempWorkspace();
    await fsp.mkdir(path.join(ws, 'src'), { recursive: true });
    await fsp.mkdir(path.join(ws, 'ignored_dir'), { recursive: true });
    await fsp.writeFile(path.join(ws, '.gitignore'), 'ignored_dir/\n*.log\n!important.log\n', 'utf8');
    await fsp.writeFile(path.join(ws, 'src', 'app.ts'), 'const greeting = "hello $(not-executed)";\nconst x = 1;\n', 'utf8');
    await fsp.writeFile(path.join(ws, 'src', 'other.txt'), 'HELLO world\n', 'utf8');
    await fsp.writeFile(path.join(ws, 'ignored_dir', 'skip.ts'), 'const greeting = "hello ignored";\n', 'utf8');
    await fsp.writeFile(path.join(ws, 'debug.log'), 'hello from log\n', 'utf8');
    await fsp.writeFile(path.join(ws, 'important.log'), 'hello $(not-executed) kept\n', 'utf8');
    await fsp.writeFile(path.join(ws, '.env'), 'GREETING=hello secret\n', 'utf8');
    await fsp.writeFile(path.join(ws, 'src', 'bin.dat'), Buffer.from([0x00, 0x01, 0x68, 0x65, 0x6c, 0x6c, 0x6f]));

    const ctx = makeContext({ workspaceDir: ws });

    const res = await searchCodeTool.execute(
      { query: 'hello $(not-executed)', caseSensitive: false },
      ctx,
    );
    expect(res.success).toBe(true);
    expect(res.output).toContain('src/app.ts:1:');
    expect(res.output).toContain('important.log:1:');
    expect(res.output).not.toContain('ignored_dir');
    expect(res.output).not.toContain('debug.log');
    expect(res.output).not.toContain('.env');

    const filtered = await searchCodeTool.execute(
      { query: 'hello', caseSensitive: true, filePattern: '*.txt' },
      ctx,
    );
    expect(filtered.success).toBe(true);
    expect(filtered.output).toBe('');

    const caseInsensitive = await searchCodeTool.execute(
      { query: 'hello', caseSensitive: false, filePattern: '*.txt' },
      ctx,
    );
    expect(caseInsensitive.success).toBe(true);
    expect(caseInsensitive.output).toContain('src/other.txt:1:HELLO world');
  });

  it('caps glob pattern length and brace-nesting depth in search_files, search_code, and list_directory', async () => {
    const ws = makeTempWorkspace();
    await fsp.writeFile(path.join(ws, 'sample.ts'), 'export const a = 1;\n', 'utf8');
    const ctx = makeContext({ workspaceDir: ws });

    const deepBrace = '{a,{b,{c,{d,e}}}}*.ts';
    const tooLong = `${'a'.repeat(520)}.ts`;
    const manyBraces = '{a,b}{c,d}{e,f}{g,h}{i,j}{k,l}{m,n}{o,p}{q,r}.ts';

    const { searchFilesTool } = await import('./filesystem/search-files.js');
    const { listDirectoryTool } = await import('./filesystem/list-directory.js');

    for (const bad of [deepBrace, tooLong, manyBraces]) {
      const r1 = await searchFilesTool.execute({ pattern: bad }, ctx);
      expect(r1.success).toBe(false);
      expect(r1.error).toMatch(/exceeds maximum|Glob pattern/i);

      const r2 = await searchCodeTool.execute({ query: 'export', filePattern: bad }, ctx);
      expect(r2.success).toBe(false);
      expect(r2.error).toMatch(/exceeds maximum|Glob pattern/i);

      const r3 = await listDirectoryTool.execute({ path: '.', pattern: bad }, ctx);
      expect(r3.success).toBe(false);
      expect(r3.error).toMatch(/exceeds maximum|Glob pattern/i);
    }

    const okBrace = '{sample,other}.{ts,js}';
    const okRes = await searchFilesTool.execute({ pattern: okBrace }, ctx);
    expect(okRes.success).toBe(true);
    expect(okRes.output).toContain('sample.ts');
  });
});
