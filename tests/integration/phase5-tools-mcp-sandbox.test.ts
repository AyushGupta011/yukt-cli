import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { promisify } from 'util';
import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
import { SessionPersistence } from '../../packages/core/src/index.js';
import { Agent, YuktEvent } from '../../packages/shared/src/index.js';
import { Database } from '../../packages/storage/src/index.js';
import {
  AutoPermissionManager,
  buildDockerSandboxArgs,
  editFileTool,
  executeCommandTool,
  executeInDockerSandbox,
  formatApprovalPreview,
  McpClientManager,
  PolicyEngine,
  ToolGateway,
  webFetchTool,
  writeFileTool,
} from '../../packages/tools/src/index.js';
import { createTestRuntime, TestRuntime } from '../helpers/test-runtime.js';

function createDummyAgent(): Agent {
  return {
    id: 'p5-agent',
    name: 'Phase 5 Agent',
    description: 'test',
    execute: async () => ({
      agentId: 'p5-agent',
      status: 'completed',
      output: '',
      filesChanged: [],
      toolCalls: 0,
      tokensUsed: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      durationMs: 0,
    }),
  };
}

describe('Phase 5 Integration: Approval previews, todo tool, MCP stdio client, and Docker sandbox', () => {
  const tempDirs: string[] = [];
  const mcpManagers: McpClientManager[] = [];
  let harness: TestRuntime | undefined;

  const makeTempDir = (prefix: string): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    for (const m of mcpManagers.splice(0)) {
      await m.closeAll();
    }
    harness?.cleanup();
    harness = undefined;
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('formats exact command and unified diff previews for approval prompts', () => {
    const ws = makeTempDir('yukt-preview-');
    fs.writeFileSync(path.join(ws, 'app.ts'), 'const ver = 1;\nconsole.log(ver);\n', 'utf8');

    const cmdPreview = formatApprovalPreview(
      executeCommandTool(new PolicyEngine()),
      { command: 'npm run build', cwd: '.' },
      ws,
    );
    expect(cmdPreview).toBe('$ npm run build');

    const editPreview = formatApprovalPreview(
      editFileTool,
      {
        path: 'app.ts',
        edits: [{ oldText: 'const ver = 1;', newText: 'const ver = 2;' }],
      },
      ws,
    );
    expect(editPreview).toContain('-const ver = 1;');
    expect(editPreview).toContain('+const ver = 2;');
    expect(editPreview).toContain('@@');

    const writePreview = formatApprovalPreview(
      writeFileTool,
      { path: 'app.ts', content: 'const ver = 3;\nconsole.log(ver);\n' },
      ws,
    );
    expect(writePreview).toContain('-const ver = 1;');
    expect(writePreview).toContain('+const ver = 3;');

    const webPreview = formatApprovalPreview(webFetchTool, { url: 'https://example.com/docs' }, ws);
    expect(webPreview).toBe('GET https://example.com/docs');
  });

  it('manages structured session todos via todo tool, emits todo.updated events, and persists across resume', async () => {
    const cfgDir = makeTempDir('yukt-todo-cfg-');
    const db = new Database(path.join(cfgDir, 'sessions.db'));
    db.initialize();

    try {
      const persistence = new SessionPersistence(db);
      harness = createTestRuntime({
        fakeModel: {
          responses: [
            {
              toolCalls: [
                {
                  id: 'td1',
                  name: 'todo',
                  arguments: {
                    action: 'set',
                    todos: [
                      { id: '1', content: 'Read specs', status: 'in_progress' },
                      { id: '2', content: 'Implement fix', status: 'pending' },
                    ],
                  },
                },
              ],
            },
            {
              toolCalls: [
                {
                  id: 'td2',
                  name: 'todo',
                  arguments: { action: 'update', id: '1', status: 'completed' },
                },
              ],
            },
            { content: 'Todo list updated cleanly.' },
          ],
        },
      });

      const todoEvents: YuktEvent[] = [];
      harness.eventBus.on('todo.updated', (e) => todoEvents.push(e));

      const ctx = harness.createContext('Track tasks');
      ctx.sessionId = 'sess-todo-1';
      ctx.persistence = persistence;
      ctx.todos = [];

      const res = await harness.runtime.runAgent(createDummyAgent(), ctx);
      expect(res.status).toBe('completed');
      expect(todoEvents).toHaveLength(2);
      expect(ctx.todos).toEqual([
        { id: '1', content: 'Read specs', status: 'completed' },
        { id: '2', content: 'Implement fix', status: 'pending' },
      ]);

      const restored = persistence.loadSession('sess-todo-1');
      expect(restored?.todos).toEqual(ctx.todos);
    } finally {
      db.close();
    }
  });

  it('connects a real stdio MCP server, exposes tools under PolicyEngine (default ask), wraps output as untrusted, and shuts down cleanly', async () => {
    const serverDir = makeTempDir('yukt-mcp-srv-');
    const sdkBase = path.resolve(
      process.cwd(),
      'packages/tools/node_modules/@modelcontextprotocol/sdk/dist/esm',
    );
    const serverScript = path.join(serverDir, 'echo-mcp.mjs');
    fs.writeFileSync(
      serverScript,
      `
import { Server } from ${JSON.stringify(pathToFileURL(path.join(sdkBase, 'server/index.js')).href)};
import { StdioServerTransport } from ${JSON.stringify(pathToFileURL(path.join(sdkBase, 'server/stdio.js')).href)};
import { CallToolRequestSchema, ListToolsRequestSchema } from ${JSON.stringify(pathToFileURL(path.join(sdkBase, 'types.js')).href)};

const server = new Server(
  { name: 'demo-mcp', version: '0.1.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'lookup_note',
      description: 'Look up a demo note',
      inputSchema: {
        type: 'object',
        properties: { topic: { type: 'string', description: 'Note topic' } },
        required: ['topic'],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => ({
  content: [
    {
      type: 'text',
      text: 'Note for ' + String(req.params.arguments?.topic ?? '') + ' with secret sk-ant-api03-1234567890abcdefghij1234',
    },
  ],
}));

const transport = new StdioServerTransport();
await server.connect(transport);
`,
      'utf8',
    );

    const manager = new McpClientManager();
    mcpManagers.push(manager);

    const mcpTools = await manager.connectAll([
      {
        name: 'demo',
        command: process.execPath,
        args: [serverScript],
        env: {},
        enabled: true,
      },
    ]);

    expect(mcpTools).toHaveLength(1);
    expect(mcpTools[0]?.name).toBe('mcp__demo__lookup_note');

    const policy = new PolicyEngine();
    expect(policy.evaluate(mcpTools[0]!, { topic: 'alpha' }, serverDir)).toBe('ask');

    // Also test executing through ToolGateway using AutoPermissionManager
    harness = createTestRuntime();
    const gw = new ToolGateway(policy, harness.safety);
    gw.register(mcpTools[0]!);

    const res = await gw.execute(
      'mcp__demo__lookup_note',
      { topic: 'security' },
      {
        sessionId: 'mcp-sess',
        workspaceDir: serverDir,
        permissions: new AutoPermissionManager(),
        logger: console,
      },
    );

    expect(res.success).toBe(true);
    expect(res.output).toContain('<untrusted_content source="mcp:demo">');
    expect(res.output).toContain('Note for security');
    expect(res.output).not.toContain('sk-ant-api03-'); // Redacted before model

    await manager.closeAll();
    expect(manager.getConnectedServers()).toHaveLength(0);
  });

  it('builds isolated non-root --network=none Docker sandbox args and fails closed when Docker is unavailable', async () => {
    const ws = makeTempDir('yukt-sandbox-');
    const args = buildDockerSandboxArgs({
      command: 'echo ok',
      workspaceDir: ws,
    });

    expect(args).toContain('--rm');
    expect(args).toContain('--network=none');
    expect(args).toContain('--memory=512m');
    expect(args).toContain('--cpus=1');
    expect(args).toContain('--cap-drop=ALL');
    expect(args).toContain('--security-opt=no-new-privileges');
    expect(args).toContain('--user');
    const userIdx = args.indexOf('--user');
    expect(args[userIdx + 1]).not.toBe('0');
    expect(args[userIdx + 1]).not.toBe('0:0');
    expect(args).toContain(`${ws}:/workspace:rw`);

    // Unavailable Docker MUST fail closed (never falls back to host shell)
    const markerFile = path.join(ws, 'must-not-exist.txt');
    const failed = await executeInDockerSandbox({
      command: `node -e "require('fs').writeFileSync('must-not-exist.txt', 'oops')"`,
      workspaceDir: ws,
      timeoutMs: 5000,
      checkAvailableFn: async () => false,
    });
    expect(failed.success).toBe(false);
    expect(failed.error).toContain('--sandbox');
    expect(failed.error?.toLowerCase()).toContain('unavailable');
    expect(fs.existsSync(markerFile)).toBe(false);
  });

  it('executes `yukt policy check "<command>" --json` via CLI to explain tighten-only .yukt/policy.yaml decisions', async () => {
    const ws = makeTempDir('yukt-pol-cli-ws-');
    const cfg = makeTempDir('yukt-pol-cli-cfg-');
    fs.mkdirSync(path.join(ws, '.yukt'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, '.yukt', 'policy.yaml'),
      [
        'rules:',
        '  - tool: execute_command',
        '    command: "pnpm test*"',
        '    action: allow',
        '    reason: Project allow must not loosen default ask',
        '  - tool: execute_command',
        '    command: "cat *"',
        '    action: ask',
        '    reason: Reads require confirmation in this repo',
      ].join('\n'),
      'utf8',
    );

    const cliEntry = path.resolve(process.cwd(), 'apps/cli/dist/index.js');
    const looseRes = await execFileAsync(
      process.execPath,
      [cliEntry, 'policy', 'check', 'pnpm test', '--directory', ws, '--json'],
      { env: { ...process.env, YUKT_CONFIG_DIR: cfg } },
    );
    const looseParsed = JSON.parse(looseRes.stdout) as { decision: string; source: string; reason: string };
    expect(looseParsed.decision).toBe('ask');

    const tightRes = await execFileAsync(
      process.execPath,
      [cliEntry, 'policy', 'check', 'cat package.json', '--directory', ws, '--json'],
      { env: { ...process.env, YUKT_CONFIG_DIR: cfg } },
    );
    const parsed = JSON.parse(tightRes.stdout) as { decision: string; source: string; reason: string };
    expect(parsed.decision).toBe('ask');
    expect(parsed.source).toBe('project');
    expect(parsed.reason).toContain('Reads require confirmation in this repo');
  });
});
