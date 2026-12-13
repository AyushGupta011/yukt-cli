import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootstrap } from '../../apps/cli/src/bootstrap/index.js';
import { ConfigManager } from '../../packages/config/src/index.js';

describe('Config migration (configVersion) and minimal config creation', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  function makeTempDir(prefix: string) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it('migrates legacy config.json without configVersion when maxAgentIterations === 3, creates backup, and prints one-line notice', async () => {
    const tmp = makeTempDir('yukt-cfg-migrate-');
    const configDir = path.join(tmp, 'config');
    const workspaceDir = path.join(tmp, 'ws');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });

    const legacyFixture = {
      defaultModel: 'gpt-4o-mini',
      mode: 'edit',
      limits: {
        maxToolCalls: 100,
        maxAgentIterations: 3,
        maxRuntimeSeconds: 1800,
      },
    };
    const configPath = path.join(configDir, 'config.json');
    const originalRaw = JSON.stringify(legacyFixture, null, 2);
    fs.writeFileSync(configPath, originalRaw, 'utf8');

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const manager = await ConfigManager.create(configDir);

    expect(manager.getLimits().maxAgentIterations).toBeUndefined();
    expect(manager.getLimits().maxToolCalls).toBe(100);
    expect(manager.getDefaultModel()).toBe('gpt-4o-mini');

    // Backup preserved verbatim
    const backupPath = `${configPath}.bak`;
    expect(fs.existsSync(backupPath)).toBe(true);
    expect(fs.readFileSync(backupPath, 'utf8')).toBe(originalRaw);

    // Migrated file has configVersion and no maxAgentIterations
    const migratedDisk = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      configVersion?: number;
      limits?: Record<string, unknown>;
    };
    expect(migratedDisk.configVersion).toBe(1);
    expect(migratedDisk.limits?.maxAgentIterations).toBeUndefined();
    expect(migratedDisk.limits?.maxToolCalls).toBe(100);

    // Printed one-line notice
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const noticeMsg = String(errorSpy.mock.calls[0]?.[0] ?? '');
    expect(noticeMsg).not.toContain('\n');
    expect(noticeMsg.toLowerCase()).toContain('migrat');
    expect(noticeMsg).toContain('config.json.bak');

    // Interactive and headless defaults now apply instead of 3
    errorSpy.mockClear();
    const app = await bootstrap({ directory: workspaceDir, configDir });
    try {
      expect(app.safetyLayer.getBudgetLimits().maxAgentIterations).toBe(40);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      await app.shutdown();
    }
  });

  it('does not drop custom limits or v1 configs with explicit maxAgentIterations === 3', async () => {
    const tmp = makeTempDir('yukt-cfg-preserve-');
    const customDir = path.join(tmp, 'custom');
    const v1Dir = path.join(tmp, 'v1');
    fs.mkdirSync(customDir, { recursive: true });
    fs.mkdirSync(v1Dir, { recursive: true });

    fs.writeFileSync(
      path.join(customDir, 'config.json'),
      JSON.stringify({ limits: { maxAgentIterations: 15 } }, null, 2),
      'utf8',
    );
    fs.writeFileSync(
      path.join(v1Dir, 'config.json'),
      JSON.stringify({ configVersion: 1, limits: { maxAgentIterations: 3 } }, null, 2),
      'utf8',
    );

    const customMgr = await ConfigManager.create(customDir);
    expect(customMgr.getLimits().maxAgentIterations).toBe(15);
    expect(fs.existsSync(path.join(customDir, 'config.json.bak'))).toBe(false);

    const v1Mgr = await ConfigManager.create(v1Dir);
    expect(v1Mgr.getLimits().maxAgentIterations).toBe(3);
    expect(fs.existsSync(path.join(v1Dir, 'config.json.bak'))).toBe(false);
  });

  it('does not serialize default settings when creating a fresh config.json', async () => {
    const tmp = makeTempDir('yukt-cfg-minimal-');
    const configDir = path.join(tmp, 'fresh');

    const mgr = await ConfigManager.create(configDir);
    expect(mgr.getConfig().mode).toBe('edit');
    expect(mgr.getLimits().maxToolCalls).toBe(100);

    const written = JSON.parse(
      fs.readFileSync(path.join(configDir, 'config.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(written).toEqual({ configVersion: 1 });
    expect(written).not.toHaveProperty('limits');
    expect(written).not.toHaveProperty('context');
    expect(written).not.toHaveProperty('permissions');
    expect(written).not.toHaveProperty('mode');
  });
});
