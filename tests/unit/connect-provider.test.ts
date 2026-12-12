import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrap } from '../../apps/cli/src/bootstrap/index.js';
import { handleCommand } from '../../apps/cli/src/commands/slash-commands.js';

describe('/connect live provider registration', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it('connects a provider live via /connect and populates modelRegistry immediately', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-connect-'));
    tempDirs.push(tmp);
    const configDir = path.join(tmp, 'config');
    const workspaceDir = path.join(tmp, 'ws');
    fs.mkdirSync(workspaceDir, { recursive: true });

    const app = await bootstrap({ directory: workspaceDir, configDir });
    try {
      const output = await handleCommand('/connect gemini test-gemini-key', app);
      expect(output).toContain('Connected Google Gemini');
      expect(output).toContain('`');
      expect(app.providerRegistry.get('gemini')).toBeDefined();
      const geminiModels = app.modelRegistry.findByProvider('gemini');
      expect(geminiModels.length).toBeGreaterThan(0);

      const modelsOutput = await handleCommand('/models', app);
      expect(modelsOutput).toContain('gemini/');
    } finally {
      await app.shutdown();
    }
  });

  it('connects a configured openai-compatible provider live against an HTTP endpoint', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-connect-http-'));
    tempDirs.push(tmp);
    const configDir = path.join(tmp, 'config');
    const workspaceDir = path.join(tmp, 'ws');
    fs.mkdirSync(workspaceDir, { recursive: true });

    const server = http.createServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'custom-model-1' }] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const app = await bootstrap({ directory: workspaceDir, configDir });
    try {
      const res = await app.connectProvider('custom-http', 'secret-token', {
        type: 'openai-compatible',
        name: 'Custom HTTP',
        baseUrl: `http://127.0.0.1:${port}/v1`,
      });
      expect(res.connected).toBe(true);
      expect(res.modelsCount).toBe(1);
      expect(app.modelRegistry.get('custom-model-1')?.provider).toBe('custom-http');
    } finally {
      await app.shutdown();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
