import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { scrubEnv } from '../env-scrubber.js';

const EMPTY_HOOKS_DIR = path.join(os.tmpdir(), 'yukt-empty-git-hooks');

const DIFF_CAPABLE_GIT_SUBCOMMANDS = new Set(['diff', 'log', 'show']);

export const HARDENED_GIT_ENV: Readonly<Record<string, string>> = {
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
};

/**
 * Returns a guaranteed-empty directory to pass as `-c core.hooksPath=...`
 * so repository-local `.git/hooks/*` scripts never run during Yukt git operations.
 */
export function getEmptyGitHooksDir(): string {
  fs.mkdirSync(EMPTY_HOOKS_DIR, { recursive: true });
  try {
    for (const entry of fs.readdirSync(EMPTY_HOOKS_DIR)) {
      fs.rmSync(path.join(EMPTY_HOOKS_DIR, entry), { recursive: true, force: true });
    }
  } catch {
    // Ignore cleanup errors if directory is already empty or read-only
  }
  return EMPTY_HOOKS_DIR;
}

/**
 * Builds a scrubbed child environment with `GIT_CONFIG_NOSYSTEM=1` and `GIT_TERMINAL_PROMPT=0`.
 */
export function buildHardenedGitEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  extraEnv?: Record<string, string>,
): NodeJS.ProcessEnv {
  return {
    ...scrubEnv(baseEnv),
    ...HARDENED_GIT_ENV,
    ...(extraEnv ?? {}),
  };
}

/**
 * Prepends hardened `-c` overrides (`core.fsmonitor=false`, `core.hooksPath=<empty>`,
 * `diff.external=`, `core.pager=cat`) and injects `--no-ext-diff --no-textconv` for
 * diff-producing git subcommands (`diff`, `log`, `show`).
 */
export function buildHardenedGitArgs(args: readonly string[]): string[] {
  const hooksDir = getEmptyGitHooksDir();
  const prefix = [
    '-c',
    'core.fsmonitor=false',
    '-c',
    `core.hooksPath=${hooksDir}`,
    '-c',
    'diff.external=',
    '-c',
    'core.pager=cat',
  ];

  const resultArgs = [...args];
  let subIdx = -1;
  for (let i = 0; i < resultArgs.length; i++) {
    const token = resultArgs[i]!;
    if (token === '--') break;
    if (token === '-c' || token === '-C') {
      i++;
      continue;
    }
    if (token.startsWith('-')) continue;
    subIdx = i;
    break;
  }

  if (subIdx >= 0) {
    const subcommand = resultArgs[subIdx]!.toLowerCase();
    if (DIFF_CAPABLE_GIT_SUBCOMMANDS.has(subcommand)) {
      const injected: string[] = [];
      if (!resultArgs.includes('--no-ext-diff')) injected.push('--no-ext-diff');
      if (!resultArgs.includes('--no-textconv')) injected.push('--no-textconv');
      if (injected.length > 0) {
        resultArgs.splice(subIdx + 1, 0, ...injected);
      }
    }
  }

  return [...prefix, ...resultArgs];
}
