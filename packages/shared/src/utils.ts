import { randomUUID } from 'crypto';
import path from 'path';

export function generateId(length?: number): string {
  if (length === undefined) {
    return randomUUID();
  }
  let out = '';
  while (out.length < length) {
    out += randomUUID().replace(/-/g, '');
  }
  return out.slice(0, length);
}

export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 4) return '*'.repeat(value.length);
  return value.substring(0, 4) + '*'.repeat(Math.max(0, value.length - 4));
}

export function truncate(str: string, maxLen: number): string {
  if (!str) return str;
  if (str.length <= maxLen) return str;
  return str.substring(0, maxLen - 3) + '...';
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${s % 60}s`;
}

export function formatTokens(n: number): string {
  return n.toLocaleString();
}

export function isAbsolutePath(p: string): boolean {
  return path.isAbsolute(p);
}

export function normalizePath(p: string): string {
  return path.normalize(p).replace(/\\/g, '/');
}

export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export async function retry<T>(fn: () => Promise<T>, options: { maxRetries: number; delayMs: number; backoff?: boolean }): Promise<T> {
  let attempt = 0;
  while (attempt <= options.maxRetries) {
    try {
      return await fn();
    } catch (err) {
      if (attempt === options.maxRetries) throw err;
      attempt++;
      const wait = options.backoff ? options.delayMs * attempt : options.delayMs;
      await sleep(wait);
    }
  }
  throw new Error('Unreachable');
}
