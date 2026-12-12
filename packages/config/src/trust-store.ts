import crypto from 'crypto';
import fs from 'fs-extra';
import * as nativeFs from 'fs';
import path from 'path';
import { getTrustedProjectsPath, ensureConfigDirs } from './paths.js';

export interface TrustedProjectEntry {
  hash: string;
  trustedAt: string;
}

export interface ProjectTrustStatus {
  hasConfig: boolean;
  trusted: boolean;
  reason: 'none' | 'trusted' | 'untrusted' | 'changed';
  hash: string | null;
  configPath: string;
  projectDir: string;
}

export function getProjectConfigPath(projectDir: string): string {
  return path.join(projectDir, '.yukt', 'config.json');
}

export function normalizeProjectDir(projectDir: string): string {
  let canonical: string;
  try {
    canonical = nativeFs.realpathSync.native(projectDir);
  } catch {
    canonical = path.resolve(projectDir);
  }
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

export function computeProjectConfigHash(projectDir: string): string | null {
  const configPath = getProjectConfigPath(projectDir);
  if (!nativeFs.existsSync(configPath)) {
    return null;
  }
  const content = nativeFs.readFileSync(configPath);
  return crypto.createHash('sha256').update(content).digest('hex');
}

export class ProjectTrustStore {
  private readonly trustFilePath: string;
  private readonly configDir?: string;

  constructor(configDir?: string) {
    this.configDir = configDir;
    this.trustFilePath = getTrustedProjectsPath(configDir);
  }

  private readAll(): Record<string, TrustedProjectEntry> {
    if (!nativeFs.existsSync(this.trustFilePath)) {
      return {};
    }
    try {
      const raw = nativeFs.readFileSync(this.trustFilePath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
      }
      return parsed as Record<string, TrustedProjectEntry>;
    } catch {
      return {};
    }
  }

  private async writeAll(entries: Record<string, TrustedProjectEntry>): Promise<void> {
    await ensureConfigDirs(this.configDir);
    await fs.writeJson(this.trustFilePath, entries, { spaces: 2, mode: 0o600 });
    try {
      await fs.chmod(this.trustFilePath, 0o600);
    } catch {
      // Ignore chmod failures on non-POSIX filesystems
    }
  }

  checkTrust(projectDir: string): ProjectTrustStatus {
    const normalizedDir = normalizeProjectDir(projectDir);
    const configPath = getProjectConfigPath(projectDir);
    const currentHash = computeProjectConfigHash(projectDir);

    if (!currentHash) {
      return {
        hasConfig: false,
        trusted: false,
        reason: 'none',
        hash: null,
        configPath,
        projectDir: normalizedDir,
      };
    }

    const entries = this.readAll();
    const existing = entries[normalizedDir];
    if (!existing) {
      return {
        hasConfig: true,
        trusted: false,
        reason: 'untrusted',
        hash: currentHash,
        configPath,
        projectDir: normalizedDir,
      };
    }

    if (existing.hash !== currentHash) {
      return {
        hasConfig: true,
        trusted: false,
        reason: 'changed',
        hash: currentHash,
        configPath,
        projectDir: normalizedDir,
      };
    }

    return {
      hasConfig: true,
      trusted: true,
      reason: 'trusted',
      hash: currentHash,
      configPath,
      projectDir: normalizedDir,
    };
  }

  async trustProject(projectDir: string): Promise<TrustedProjectEntry | null> {
    const currentHash = computeProjectConfigHash(projectDir);
    if (!currentHash) {
      return null;
    }
    const normalizedDir = normalizeProjectDir(projectDir);
    const entries = this.readAll();
    const entry: TrustedProjectEntry = {
      hash: currentHash,
      trustedAt: new Date().toISOString(),
    };
    entries[normalizedDir] = entry;
    await this.writeAll(entries);
    return entry;
  }

  async revokeTrust(projectDir: string): Promise<void> {
    const normalizedDir = normalizeProjectDir(projectDir);
    const entries = this.readAll();
    if (normalizedDir in entries) {
      delete entries[normalizedDir];
      await this.writeAll(entries);
    }
  }
}
