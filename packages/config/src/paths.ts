import os from 'os';
import path from 'path';
import fs from 'fs-extra';

export function getConfigDir(overrideDir?: string): string {
  if (overrideDir) return overrideDir;
  if (process.env.YUKT_CONFIG_DIR) return process.env.YUKT_CONFIG_DIR;
  const homeDir = os.homedir();
  return path.join(homeDir, '.yukt');
}

export function getConfigPath(configDir?: string): string {
  return path.join(getConfigDir(configDir), 'config.json');
}

export function getCredentialsPath(configDir?: string): string {
  return path.join(getConfigDir(configDir), 'credentials.json');
}

export function getLogsDir(configDir?: string): string {
  return path.join(getConfigDir(configDir), 'logs');
}

export function getCacheDir(configDir?: string): string {
  return path.join(getConfigDir(configDir), 'cache');
}

export function getMcpConfigPath(configDir?: string): string {
  return path.join(getConfigDir(configDir), 'mcp.json');
}

export function getSessionsDbPath(configDir?: string): string {
  return path.join(getConfigDir(configDir), 'sessions.db');
}

export function getTrustedProjectsPath(configDir?: string): string {
  return path.join(getConfigDir(configDir), 'trusted-projects.json');
}

export function getBackupsDir(configDir?: string): string {
  return path.join(getConfigDir(configDir), 'backups');
}

export function getSessionTracePath(sessionId: string, configDir?: string): string {
  const safeId = sessionId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(getLogsDir(configDir), `${safeId}.jsonl`);
}

export async function ensureConfigDirs(configDir?: string): Promise<void> {
  await fs.ensureDir(getConfigDir(configDir));
  await fs.ensureDir(getLogsDir(configDir));
  await fs.ensureDir(getCacheDir(configDir));
  await fs.ensureDir(getBackupsDir(configDir));
}
