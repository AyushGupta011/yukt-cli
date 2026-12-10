import os from 'os';
import path from 'path';
import fs from 'fs-extra';

export function getConfigDir(): string {
  const homeDir = os.homedir();
  return path.join(homeDir, '.yukt');
}

export function getConfigPath(): string {
  return path.join(getConfigDir(), 'config.json');
}

export function getCredentialsPath(): string {
  return path.join(getConfigDir(), 'credentials.json');
}

export function getLogsDir(): string {
  return path.join(getConfigDir(), 'logs');
}

export function getCacheDir(): string {
  return path.join(getConfigDir(), 'cache');
}

export function getMcpConfigPath(): string {
  return path.join(getConfigDir(), 'mcp.json');
}

export function getSessionsDbPath(): string {
  return path.join(getConfigDir(), 'sessions.db');
}

export async function ensureConfigDirs(): Promise<void> {
  await fs.ensureDir(getConfigDir());
  await fs.ensureDir(getLogsDir());
  await fs.ensureDir(getCacheDir());
}
