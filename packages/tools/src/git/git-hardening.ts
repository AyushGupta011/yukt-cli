import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SecretDetector } from '@yukt/shared';
import { scrubEnv } from '../env-scrubber.js';

const EMPTY_HOOKS_DIR = path.join(os.tmpdir(), 'yukt-empty-git-hooks');

const DIFF_CAPABLE_GIT_SUBCOMMANDS = new Set(['diff', 'log', 'show']);

const gitSecretDetector = new SecretDetector();

export const GIT_SENSITIVE_PATHSPEC_EXCLUDES: readonly string[] = [
  ':(exclude).env',
  ':(exclude).env.*',
  ':(exclude)**/.env',
  ':(exclude)**/.env.*',
  ':(exclude).npmrc',
  ':(exclude)**/.npmrc',
  ':(exclude).netrc',
  ':(exclude)**/.netrc',
  ':(exclude).git-credentials',
  ':(exclude)**/.git-credentials',
  ':(exclude).pypirc',
  ':(exclude)**/.pypirc',
  ':(exclude).vault*',
  ':(exclude)**/.vault*',
  ':(exclude)credentials.json',
  ':(exclude)**/credentials.json',
  ':(exclude)service-account*.json',
  ':(exclude)**/service-account*.json',
  ':(exclude)secrets.*',
  ':(exclude)**/secrets.*',
  ':(exclude)id_rsa*',
  ':(exclude)**/id_rsa*',
  ':(exclude)id_ed25519*',
  ':(exclude)**/id_ed25519*',
  ':(exclude)id_ecdsa*',
  ':(exclude)**/id_ecdsa*',
  ':(exclude)id_dsa*',
  ':(exclude)**/id_dsa*',
  ':(exclude)*.pem',
  ':(exclude)*.key',
  ':(exclude)*.pfx',
  ':(exclude)*.p12',
  ':(exclude)*.jks',
  ':(exclude)*.keystore',
  ':(exclude)*.tfstate',
  ':(exclude)*.tfstate.*',
  ':(exclude)*.tfvars',
  ':(exclude)*.tfvars.*',
  ':(exclude)*.kdbx',
  ':(exclude)*.secret',
  ':(exclude).docker/config.json',
  ':(exclude)**/.docker/config.json',
  ':(exclude).kube/**',
  ':(exclude).ssh/**',
  ':(exclude).aws/**',
  ':(exclude).yukt/**',
  ':(exclude).gnupg/**',
  ':(exclude)gh/hosts.yml',
  ':(exclude)**/gh/hosts.yml',
];

export const HARDENED_GIT_ENV: Readonly<Record<string, string>> = {
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
};

/**
 * Redacts detected secrets from git stdout/stderr before surfacing to the model or user.
 */
export function redactGitOutput(text: string): string {
  return text ? gitSecretDetector.redact(text) : text;
}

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

function hasObjectPathArg(args: readonly string[], subIdx: number): boolean {
  for (let i = subIdx + 1; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') return false;
    if (!arg.startsWith('-') && arg.includes(':') && !/^[a-zA-Z]:/.test(arg)) {
      return true;
    }
  }
  return false;
}

/**
 * Prepends hardened `-c` overrides (`core.fsmonitor=false`, `core.hooksPath=<empty>`,
 * `diff.external=`, `core.pager=cat`), injects `--no-ext-diff --no-textconv` for
 * `diff`/`log`/`show`, and appends sensitive-file `:(exclude)` pathspecs so git
 * history/diffs do not leak sensitive files.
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

      if (!hasObjectPathArg(resultArgs, subIdx)) {
        const dashDashIdx = resultArgs.indexOf('--', subIdx + 1);
        if (dashDashIdx === -1) {
          resultArgs.push('--', '.', ...GIT_SENSITIVE_PATHSPEC_EXCLUDES);
        } else {
          const tailAfterDashDash = resultArgs.slice(dashDashIdx + 1);
          if (tailAfterDashDash.length === 0) {
            resultArgs.push('.', ...GIT_SENSITIVE_PATHSPEC_EXCLUDES);
          } else {
            resultArgs.push(...GIT_SENSITIVE_PATHSPEC_EXCLUDES);
          }
        }
      }
    }
  }

  return [...prefix, ...resultArgs];
}
