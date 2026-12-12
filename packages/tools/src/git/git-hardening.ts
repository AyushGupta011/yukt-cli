import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SecretDetector } from '@yukt/shared';
import { scrubEnv } from '../env-scrubber.js';

const EMPTY_HOOKS_DIR = path.join(os.tmpdir(), `yukt-empty-git-hooks-${process.pid}`);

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
  if (!fs.existsSync(EMPTY_HOOKS_DIR)) {
    fs.mkdirSync(EMPTY_HOOKS_DIR, { recursive: true });
  }
  try {
    const entries = fs.readdirSync(EMPTY_HOOKS_DIR);
    for (const entry of entries) {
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

export interface UnsafeGitConfigReport {
  hasUnsafeConfig: boolean;
  configPath?: string;
  filters: string[];
  diffDrivers: string[];
  mergeDrivers: string[];
  hasDiffExternal: boolean;
  hasFsmonitor: boolean;
  hasCustomHooksPath: boolean;
  hasIncludes: boolean;
  findings: string[];
}

function resolveGitConfigPath(startDir: string): string | undefined {
  let current = path.resolve(startDir);
  for (let depth = 0; depth < 32; depth++) {
    const dotGitPath = path.join(current, '.git');
    try {
      const stat = fs.lstatSync(dotGitPath);
      if (stat.isDirectory()) {
        const cfg = path.join(dotGitPath, 'config');
        return fs.existsSync(cfg) ? cfg : undefined;
      }
      if (stat.isFile()) {
        const raw = fs.readFileSync(dotGitPath, 'utf8');
        const match = raw.match(/^\s*gitdir:\s*(.+)$/im);
        if (match && match[1]) {
          const gitDir = path.resolve(current, match[1].trim());
          const commonDirFile = path.join(gitDir, 'commondir');
          if (fs.existsSync(commonDirFile)) {
            const commonRel = fs.readFileSync(commonDirFile, 'utf8').trim();
            const commonCfg = path.join(path.resolve(gitDir, commonRel), 'config');
            if (fs.existsSync(commonCfg)) return commonCfg;
          }
          const cfg = path.join(gitDir, 'config');
          return fs.existsSync(cfg) ? cfg : undefined;
        }
      }
    } catch {
      // Ignore inaccessible ancestors
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

function stripGitConfigComment(line: string): string {
  let inQuotes = false;
  let escape = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === '\\') {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && (ch === '#' || ch === ';')) {
      return line.slice(0, i);
    }
  }
  return line;
}

function isFalsyGitBool(val: string): boolean {
  const norm = val.replace(/^["']|["']$/g, '').trim().toLowerCase();
  return norm === '' || norm === 'false' || norm === 'no' || norm === 'off' || norm === '0';
}

/**
 * Inspects a repository's local `.git/config` without spawning git so active filter,
 * diff, merge drivers, fsmonitor, hooksPath, or config includes are detected safely.
 */
export function detectUnsafeGitRepoConfig(workspaceDir: string): UnsafeGitConfigReport {
  const emptyReport: UnsafeGitConfigReport = {
    hasUnsafeConfig: false,
    filters: [],
    diffDrivers: [],
    mergeDrivers: [],
    hasDiffExternal: false,
    hasFsmonitor: false,
    hasCustomHooksPath: false,
    hasIncludes: false,
    findings: [],
  };

  if (!workspaceDir) return emptyReport;
  const configPath = resolveGitConfigPath(workspaceDir);
  if (!configPath) return emptyReport;

  let content: string;
  try {
    content = fs.readFileSync(configPath, 'utf8');
  } catch {
    return emptyReport;
  }

  const filters = new Set<string>();
  const diffDrivers = new Set<string>();
  const mergeDrivers = new Set<string>();
  const findings: string[] = [];
  let hasDiffExternal = false;
  let hasFsmonitor = false;
  let hasCustomHooksPath = false;
  let hasIncludes = false;

  let currentSection = '';
  let currentSub = '';

  for (const rawLine of content.split(/\r?\n/)) {
    const line = stripGitConfigComment(rawLine).trim();
    if (!line) continue;

    const sectionMatch = line.match(/^\[([a-zA-Z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\]$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1]!.toLowerCase();
      currentSub = sectionMatch[2] ? sectionMatch[2].replace(/\\(.)/g, '$1') : '';
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim().toLowerCase();
    const value = line.slice(eqIdx + 1).trim();
    const unquotedVal = value.replace(/^["']|["']$/g, '').trim();
    if (!unquotedVal) continue;

    if (currentSection === 'filter' && currentSub && (key === 'clean' || key === 'smudge' || key === 'process')) {
      filters.add(currentSub);
      findings.push(`filter.${currentSub}.${key}`);
    } else if (currentSection === 'diff' && currentSub && (key === 'command' || key === 'textconv')) {
      diffDrivers.add(currentSub);
      findings.push(`diff.${currentSub}.${key}`);
    } else if (currentSection === 'diff' && !currentSub && key === 'external') {
      hasDiffExternal = true;
      findings.push('diff.external');
    } else if (currentSection === 'merge' && currentSub && key === 'driver') {
      mergeDrivers.add(currentSub);
      findings.push(`merge.${currentSub}.driver`);
    } else if (currentSection === 'core' && !currentSub && key === 'fsmonitor' && !isFalsyGitBool(value)) {
      hasFsmonitor = true;
      findings.push('core.fsmonitor');
    } else if (currentSection === 'core' && !currentSub && key === 'hookspath') {
      hasCustomHooksPath = true;
      findings.push('core.hooksPath');
    } else if ((currentSection === 'include' || currentSection === 'includeif') && key === 'path') {
      hasIncludes = true;
      findings.push(`${currentSection}.path`);
    }
  }

  return {
    hasUnsafeConfig: findings.length > 0,
    configPath,
    filters: [...filters],
    diffDrivers: [...diffDrivers],
    mergeDrivers: [...mergeDrivers],
    hasDiffExternal,
    hasFsmonitor,
    hasCustomHooksPath,
    hasIncludes,
    findings,
  };
}

/**
 * Prepends hardened `-c` overrides (`core.fsmonitor=false`, `core.hooksPath=<empty>`,
 * `diff.external=`, `core.pager=cat`, and explicit overrides for any repo-local filter/diff/merge drivers),
 * injects `--no-ext-diff --no-textconv` for `diff`/`log`/`show`, and appends sensitive-file `:(exclude)`
 * pathspecs so git history/diffs do not leak sensitive files.
 */
export function buildHardenedGitArgs(args: readonly string[], cwd?: string): string[] {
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

  if (cwd) {
    const repoDrivers = detectUnsafeGitRepoConfig(cwd);
    for (const name of repoDrivers.filters) {
      prefix.push(
        '-c',
        `filter.${name}.clean=`,
        '-c',
        `filter.${name}.smudge=`,
        '-c',
        `filter.${name}.process=`,
      );
    }
    for (const name of repoDrivers.diffDrivers) {
      prefix.push('-c', `diff.${name}.command=`, '-c', `diff.${name}.textconv=`);
    }
    for (const name of repoDrivers.mergeDrivers) {
      prefix.push('-c', `merge.${name}.driver=`);
    }
  }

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
