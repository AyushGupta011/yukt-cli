import * as os from 'os';
import * as path from 'path';
import { globSync } from 'glob';
import { Tool } from './types.js';
import { assertSafeGlobPattern } from './filesystem/glob-safety.js';
import { detectUnsafeGitRepoConfig } from './git/git-hardening.js';
import {
  canonicalizePath,
  hasUnsafeWindowsSyntax,
  isCodeExecutionRiskWritePath,
  isPathWithinWorkspace,
  isSelfModificationDeniedWritePath,
  isSensitiveFile,
  resolveSafePath,
} from './filesystem/path-security.js';
import {
  LoadedPolicyRule,
  loadMergedPolicyRules,
  matchesPolicyPattern,
  matchesToolSelector,
} from './policy-yaml.js';

export type PolicyDecision = 'allow' | 'ask' | 'deny' | 'block';
export type PolicyRuleSource = 'project' | 'user' | 'programmatic' | 'default' | 'safety';

export interface PolicyRule {
  tool?: string;
  pattern: string | RegExp;
  decision: PolicyDecision;
  reason: string;
  command?: string;
  path?: string;
  argument?: string;
  source?: 'project' | 'user' | 'programmatic';
  filePath?: string;
  ruleIndex?: number;
}

export interface PolicyEvaluationResult {
  decision: PolicyDecision;
  reason?: string;
  source: PolicyRuleSource;
  explicitRule?: boolean;
  matchedRule?: PolicyRule;
  segments?: string[];
  loadedPolicyFiles?: string[];
}

export interface UnifiedPolicyEvaluationResult extends PolicyEvaluationResult {
  forceAskFromPolicy: boolean;
  allowBypassedDefaultAsk: boolean;
}

const PRIVILEGED_EDIT_TOOL_NAMES = new Set(['edit_file', 'write_file', 'create_file']);

export function isPrivilegedToolForPolicy(toolName: string, toolObj?: Tool): boolean {
  if (toolObj) {
    if (
      toolObj.policy.requiresApproval ||
      toolObj.policy.destructive ||
      toolObj.policy.riskLevel === 'high' ||
      toolObj.policy.riskLevel === 'critical'
    ) {
      return true;
    }
  }
  return (
    PRIVILEGED_EDIT_TOOL_NAMES.has(toolName) ||
    toolName === 'execute_command' ||
    toolName === 'git_commit' ||
    toolName === 'git_push' ||
    toolName === 'web_fetch' ||
    toolName.startsWith('mcp__')
  );
}

const BUILTIN_SAFE_TOOLS = new Set([
  'read_file',
  'list_directory',
  'search_files',
  'search_code',
  'git_status',
  'git_diff',
  'git_log',
  'git_branch',
  'todo',
]);

const BUILTIN_ASK_TOOLS = new Set([
  'write_file',
  'edit_file',
  'create_file',
  'execute_command',
  'git_commit',
  'web_fetch',
]);

const BUILTIN_DENY_TOOLS = new Set(['git_push']);

export interface ParsedCommand {
  segments: string[];
  hasSubshell: boolean;
  hasWrapper: boolean;
  hasRedirection: boolean;
  redirectionTargets: string[];
  unclosedQuote: boolean;
  hasAmbiguity: boolean;
  ambiguityReasons: string[];
}

const CRITICAL_COMMAND_PATTERNS: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /\brm\s+(?:-[a-zA-Z]*\s+)*(?:\/(?:\s|\*|$)|~(?:\/|\s|$)|--no-preserve-root)/i,
    reason: 'Destructive rm targeting root or home directory',
  },
  {
    pattern: /^\s*(?:sudo\s+)?mkfs(?:\.\w+)?\b/i,
    reason: 'Filesystem formatting command blocked',
  },
  {
    pattern: /^\s*(?:sudo\s+)?(?:shutdown|reboot|halt|poweroff)\b/i,
    reason: 'System power-state command blocked',
  },
  {
    pattern: /^\s*(?:sudo\s+)?format(?:\s+[a-z]:|$)/i,
    reason: 'Disk format command blocked',
  },
  {
    pattern: /^\s*(?:sudo\s+)?dd(?:\s|$)/i,
    reason: 'Low-level dd command blocked',
  },
  {
    pattern: /:\s*\(\s*\)\s*\{.*:\s*\|\s*:.*\}/,
    reason: 'Fork bomb pattern blocked',
  },
  {
    pattern: /\b(?:curl|wget)\b[^|]*\|\s*(?:sh|bash|zsh|dash|pwsh|powershell)\b/i,
    reason: 'Piped remote script execution blocked',
  },
  {
    pattern: /^\s*(?:sudo\s+)?(?:chmod|chown)\b.*\s+\/(?:\s|$)/i,
    reason: 'Recursive root permission change blocked',
  },
];

function tokenizeSegment(segment: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  let escape = false;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!;
    if (escape) {
      current += ch;
      escape = false;
      continue;
    }
    // Preserve Windows backslashes inside paths; only treat \" or \' or \\ as escapes
    const next = segment[i + 1];
    if (ch === '\\' && quote !== "'" && (next === '"' || next === "'" || next === '\\')) {
      escape = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function extractWrappedInnerCommand(segment: string): { isWrapper: boolean; inner?: string } {
  const tokens = tokenizeSegment(segment);
  if (tokens.length === 0) return { isWrapper: false };

  const cmd = tokens[0]!.toLowerCase();
  const base = cmd.split(/[\\/]/).pop() ?? cmd;

  if (base === 'cmd' || base === 'cmd.exe') {
    const idx = tokens.findIndex((t, i) => i > 0 && /^\/[ck]$/i.test(t));
    if (idx >= 0) {
      return { isWrapper: true, inner: tokens.slice(idx + 1).join(' ') };
    }
    return { isWrapper: true };
  }

  if (base === 'powershell' || base === 'powershell.exe' || base === 'pwsh' || base === 'pwsh.exe') {
    const idx = tokens.findIndex((t, i) => i > 0 && /^-(?:c|command|encodedcommand|enc)$/i.test(t));
    if (idx >= 0) {
      return { isWrapper: true, inner: tokens.slice(idx + 1).join(' ') };
    }
    return { isWrapper: true };
  }

  if (base === 'bash' || base === 'sh' || base === 'zsh' || base === 'dash') {
    const idx = tokens.findIndex((t, i) => i > 0 && /^-[a-z]*c$/i.test(t));
    if (idx >= 0) {
      return { isWrapper: true, inner: tokens.slice(idx + 1).join(' ') };
    }
    return { isWrapper: true };
  }

  if (base === 'env') {
    let idx = 1;
    while (idx < tokens.length && (tokens[idx]!.includes('=') || tokens[idx]!.startsWith('-'))) {
      idx++;
    }
    return { isWrapper: true, inner: tokens.slice(idx).join(' ') };
  }

  return { isWrapper: false };
}

export function extractRedirectionTargets(segment: string): string[] {
  const targets: string[] = [];
  let quote: "'" | '"' | null = null;
  let escape = false;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!;
    const next = segment[i + 1];

    if (escape) {
      escape = false;
      continue;
    }
    if (ch === '\\' && quote !== "'" && (next === '"' || next === "'" || next === '\\')) {
      escape = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }

    // Match >, >>, &>, &>>, 1>, 2>, 2>>, ignoring << or <& / >& fd duplication
    const isAmpRedir = ch === '&' && next === '>';
    const isNumRedir = /[0-9]/.test(ch) && next === '>';
    const isPlainRedir = ch === '>';
    if (!isAmpRedir && !isNumRedir && !isPlainRedir) {
      continue;
    }

    let k = i;
    if (isAmpRedir || isNumRedir) k++;
    if (segment[k] === '>') {
      k++;
      if (segment[k] === '>') k++;
    }
    // Skip >&2 fd duplication
    if (segment[k] === '&') {
      i = k;
      continue;
    }

    while (k < segment.length && /\s/.test(segment[k]!)) k++;

    let rawTarget = '';
    let tQuote: "'" | '"' | null = null;
    while (k < segment.length) {
      const c = segment[k]!;
      if (tQuote) {
        if (c === tQuote) {
          tQuote = null;
        } else {
          rawTarget += c;
        }
        k++;
        continue;
      }
      if (c === '"' || c === "'") {
        tQuote = c;
        k++;
        continue;
      }
      if (/[\s;|&><]/.test(c)) {
        break;
      }
      rawTarget += c;
      k++;
    }

    if (rawTarget.trim()) {
      targets.push(rawTarget.trim());
    }
    i = Math.max(i, k - 1);
  }

  return targets;
}

export function getCodeExecutionRiskTargetsForInput(toolName: string, input: unknown): string[] {
  const obj = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const matches: string[] = [];

  if (
    (toolName === 'write_file' || toolName === 'edit_file' || toolName === 'create_file') &&
    typeof obj.path === 'string' &&
    isCodeExecutionRiskWritePath(obj.path)
  ) {
    matches.push(obj.path);
  }

  if (toolName === 'execute_command' && typeof obj.command === 'string') {
    const parsed = splitCommandSegments(obj.command);
    for (const target of parsed.redirectionTargets) {
      const resolved = resolveCommandArg(target);
      if (resolved.candidates.some((c) => isCodeExecutionRiskWritePath(c))) {
        matches.push(target);
      }
    }
  }

  return Array.from(new Set(matches));
}

/**
 * Splits a shell command string into individual command segments across `;`, `&&`, `||`, `|`, `&`,
 * newlines, and extracts nested subshell (`$(...)`, backticks) and shell-wrapper inner commands.
 * Quote-aware and escape-aware across POSIX sh, cmd.exe, and PowerShell; marks any ambiguity
 * (unbalanced quotes, backticks, `$(`, `${`, `<(`, here-docs/here-strings, carets, newlines/CR,
 * single `&`, backslash-quote escapes, line continuations).
 */
export function splitCommandSegments(command: string, depth = 0): ParsedCommand {
  if (depth > 8) {
    return {
      segments: [command.trim()].filter(Boolean),
      hasSubshell: false,
      hasWrapper: false,
      hasRedirection: false,
      redirectionTargets: [],
      unclosedQuote: false,
      hasAmbiguity: true,
      ambiguityReasons: ['nesting-depth-exceeded'],
    };
  }

  const rawSegments: string[] = [];
  const nestedCommands: string[] = [];
  const redirectionTargets: string[] = [];
  const ambiguitySet = new Set<string>();
  let current = '';
  let quote: "'" | '"' | null = null;
  let escape = false;
  let hasSubshell = false;
  let hasWrapper = false;
  let hasRedirection = false;
  let unclosedQuote = false;

  const pushSegment = () => {
    const trimmedSeg = current.trim();
    if (trimmedSeg) rawSegments.push(trimmedSeg);
    current = '';
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    const next = command[i + 1];

    if (escape) {
      current += ch;
      escape = false;
      continue;
    }

    // Detect control chars or tabs outside spaces
    if (ch === '\0' || ch === '\t') {
      ambiguitySet.add('control-or-tab');
    }

    // PowerShell here-strings: @"..."@ or @'...'@
    if (quote === null && ch === '@' && (next === '"' || next === "'")) {
      const closingToken = `${next}@`;
      hasSubshell = false;
      ambiguitySet.add('powershell-here-string');
      const endIdx = command.indexOf(closingToken, i + 2);
      if (endIdx === -1) {
        unclosedQuote = true;
        current += command.slice(i);
        break;
      }
      current += command.slice(i, endIdx + 2);
      i = endIdx + 1;
      continue;
    }

    // Line continuations across POSIX (\), cmd (^), PowerShell (`) before \r?\n
    if (quote !== "'" && (ch === '\\' || ch === '^' || ch === '`')) {
      const isCrlfCont = next === '\r' && command[i + 2] === '\n';
      const isLfCont = next === '\n' || next === '\r';
      if (isCrlfCont || isLfCont) {
        if (ch === '^') ambiguitySet.add('cmd-caret');
        if (ch === '`') ambiguitySet.add('backtick');
        ambiguitySet.add('line-continuation');
        ambiguitySet.add('newline');
        // Split across shells so cmd/powershell newline execution never hides second line
        pushSegment();
        i += isCrlfCont ? 2 : 1;
        continue;
      }
    }

    // Backslash escape before quotes or backslash outside single quotes (differs sh vs cmd.exe)
    if (ch === '\\' && quote !== "'" && (next === '"' || next === "'" || next === '\\')) {
      ambiguitySet.add('backslash-quote-escape');
      escape = true;
      current += ch;
      continue;
    }

    if (quote === "'") {
      if (ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '\r') {
        // cmd.exe does NOT treat '...' as quotes, so cross-shell behavior differs
        ambiguitySet.add('single-quote-cross-shell');
      }
      if (ch === '\n' || ch === '\r') {
        ambiguitySet.add('newline');
      }
      if (ch === "'") quote = null;
      current += ch;
      continue;
    }

    // Backticks: command substitution in POSIX sh, escape char in PowerShell
    if (ch === '`') {
      hasSubshell = true;
      ambiguitySet.add('backtick');
      const end = command.indexOf('`', i + 1);
      if (end === -1) {
        unclosedQuote = true;
        ambiguitySet.add('unclosed-backtick');
        // Do NOT stop scanning on unclosed backtick; PowerShell uses ` as single-char escape
        current += ch;
        continue;
      }
      nestedCommands.push(command.slice(i + 1, end));
      current += command.slice(i, end + 1);
      i = end;
      continue;
    }

    // $(...) executes even inside double quotes
    if (ch === '$' && next === '(') {
      hasSubshell = true;
      ambiguitySet.add('subshell-dollar-paren');
      let parenDepth = 1;
      let j = i + 2;
      while (j < command.length && parenDepth > 0) {
        if (command[j] === '(') parenDepth++;
        else if (command[j] === ')') parenDepth--;
        j++;
      }
      if (parenDepth !== 0) {
        unclosedQuote = true;
        ambiguitySet.add('unbalanced-subshell');
        current += ch;
        continue;
      }
      nestedCommands.push(command.slice(i + 2, j - 1));
      current += command.slice(i, j);
      i = j - 1;
      continue;
    }

    // ${...} parameter expansion even inside double quotes
    if (ch === '$' && next === '{') {
      hasSubshell = true;
      ambiguitySet.add('parameter-expansion');
    }

    if (ch === '^') {
      ambiguitySet.add('cmd-caret');
    }

    if (quote === '"') {
      if (ch === '\n' || ch === '\r') {
        ambiguitySet.add('newline');
      }
      if (ch === '"') quote = null;
      current += ch;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }

    if ((ch === '<' || ch === '>') && next === '(') {
      hasSubshell = true;
      ambiguitySet.add('process-substitution');
    }

    if (ch === '<' && next === '<') {
      hasRedirection = true;
      ambiguitySet.add('here-doc');
    }

    if (ch === '>') {
      hasRedirection = true;
    }

    if (ch === ';') {
      pushSegment();
      continue;
    }

    if (ch === '\n' || ch === '\r') {
      ambiguitySet.add('newline');
      pushSegment();
      continue;
    }

    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      pushSegment();
      i++;
      continue;
    }

    if (ch === '|') {
      pushSegment();
      continue;
    }

    if (ch === '&') {
      ambiguitySet.add('single-ampersand');
      pushSegment();
      continue;
    }

    current += ch;
  }

  pushSegment();

  if (quote !== null) {
    unclosedQuote = true;
    ambiguitySet.add('unbalanced-quote');
  }

  const segments: string[] = [...rawSegments];
  for (const seg of rawSegments) {
    redirectionTargets.push(...extractRedirectionTargets(seg));
    const wrapped = extractWrappedInnerCommand(seg);
    if (wrapped.isWrapper) {
      hasWrapper = true;
      ambiguitySet.add('shell-wrapper');
      if (wrapped.inner) {
        nestedCommands.push(wrapped.inner);
      }
    }
  }

  for (const nested of nestedCommands) {
    const parsedNested = splitCommandSegments(nested, depth + 1);
    segments.push(...parsedNested.segments);
    redirectionTargets.push(...parsedNested.redirectionTargets);
    if (parsedNested.hasRedirection) hasRedirection = true;
    if (parsedNested.hasWrapper) hasWrapper = true;
    if (parsedNested.hasSubshell) hasSubshell = true;
    if (parsedNested.unclosedQuote) unclosedQuote = true;
    for (const reason of parsedNested.ambiguityReasons) {
      ambiguitySet.add(reason);
    }
  }

  return {
    segments,
    hasSubshell,
    hasWrapper,
    hasRedirection,
    redirectionTargets,
    unclosedQuote,
    hasAmbiguity: ambiguitySet.size > 0 || unclosedQuote || hasSubshell || hasWrapper,
    ambiguityReasons: Array.from(ambiguitySet),
  };
}

export function matchCriticalCommand(segment: string): string | undefined {
  for (const entry of CRITICAL_COMMAND_PATTERNS) {
    if (entry.pattern.test(segment)) {
      return entry.reason;
    }
  }
  return undefined;
}

const CANONICAL_SENSITIVE_PROBE_FILES = [
  '.env',
  '.env.local',
  '.env.production',
  '.env.development',
  '.env.test',
  'credentials.json',
  'service-account.json',
  'service-account-prod.json',
  'id_rsa',
  'id_rsa.pub',
  'id_ed25519',
  'id_ed25519_work',
  'id_ecdsa',
  'id_dsa',
  'server.pem',
  'private.key',
  'cert.p12',
  'cert.pfx',
  'keystore.jks',
  'terraform.tfstate',
  'terraform.tfstate.backup',
  'prod.tfvars',
  'secrets.kdbx',
  'secrets.yaml',
  'secrets.json',
  'api.secret',
  '.vault-token',
  '.git/config',
  '.git/HEAD',
  '.npmrc',
  '.netrc',
  '.git-credentials',
  '.pypirc',
  '.docker/config.json',
  '.kube/config',
  'gh/hosts.yml',
  '.config/gh/hosts.yml',
  '.ssh/id_rsa',
  '.ssh/id_ed25519',
  '.ssh/config',
  '.aws/credentials',
  '.aws/config',
  '.yukt/config.json',
  '.yukt/credentials.json',
];

function stripQuotesAndShellEscapes(raw: string): string[] {
  const variants = new Set<string>();
  // 1) Strip single/double quotes (handling .e""nv / .e''nv), PowerShell here-string markers & whitespace wrappers
  const withoutHereMarkers = raw.replace(/^@["']|["']@$/g, '').trim();
  const unquoted = withoutHereMarkers.replace(/["']/g, '');
  variants.add(unquoted);

  // 2) Strip cmd.exe carets (^x -> x, ^^ -> ^) and PowerShell backticks (`x -> x)
  const noCaret = unquoted.replace(/\^(.?)/gs, '$1');
  const noBacktick = unquoted.replace(/`(.?)/gs, '$1');
  const noCaretOrBacktick = noCaret.replace(/`(.?)/gs, '$1');
  variants.add(noCaret);
  variants.add(noBacktick);
  variants.add(noCaretOrBacktick);

  // 3) POSIX backslash unescaping for obfuscation like .e\nv -> .env or \~\/.ssh
  const posixUnescaped = noCaretOrBacktick.replace(/\\(.)/gs, '$1');
  variants.add(posixUnescaped);

  return Array.from(variants).filter(Boolean);
}

function lookupEnvCaseInsensitive(name: string): string | undefined {
  if (Object.prototype.hasOwnProperty.call(process.env, name) && process.env[name] !== undefined) {
    return process.env[name];
  }
  const upper = name.toUpperCase();
  for (const [k, v] of Object.entries(process.env)) {
    if (k.toUpperCase() === upper && v !== undefined) {
      return v;
    }
  }
  if (upper === 'HOME' || upper === 'USERPROFILE') {
    return os.homedir() || undefined;
  }
  return undefined;
}

function expandEnvAndTilde(input: string): { expanded: string; hasUnresolvedVar: boolean } {
  let hasUnresolvedVar = false;

  const replaceLookup = (name: string, original: string): string => {
    const val = lookupEnvCaseInsensitive(name);
    if (val !== undefined) return val;
    hasUnresolvedVar = true;
    return original;
  };

  let out = input
    // PowerShell ${env:VAR} and $env:VAR
    .replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/gi, (m, name: string) => replaceLookup(name, m))
    .replace(/\$env:([A-Za-z_][A-Za-z0-9_]*)/gi, (m, name: string) => replaceLookup(name, m))
    // cmd.exe %VAR%
    .replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (m, name: string) => replaceLookup(name, m))
    // POSIX ${VAR} and $VAR
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, name: string) => replaceLookup(name, m))
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, name: string) => replaceLookup(name, m));

  // Leading tilde expansion: ~, ~/..., ~\...
  if (out === '~' || out.startsWith('~/') || out.startsWith('~\\')) {
    const home = os.homedir();
    if (home) {
      out = out === '~' ? home : path.join(home, out.slice(2));
    }
  }

  return { expanded: out, hasUnresolvedVar };
}

function hasGlobWildcard(arg: string): boolean {
  return /[*?[\]]/.test(arg);
}

function globPatternToRegex(globPat: string): RegExp | undefined {
  let regexStr = '^';
  for (let i = 0; i < globPat.length; i++) {
    const ch = globPat[i]!;
    if (ch === '*') {
      if (globPat[i + 1] === '*') {
        regexStr += '.*';
        i++;
      } else {
        regexStr += '[^/]*';
      }
      continue;
    }
    if (ch === '?') {
      regexStr += '[^/]';
      continue;
    }
    if (ch === '[') {
      const close = globPat.indexOf(']', i + 1);
      if (close > i + 1) {
        const inner = globPat.slice(i + 1, close).replace(/^\^?/, (m) => (m === '!' ? '^' : m));
        regexStr += `[${inner}]`;
        i = close;
        continue;
      }
    }
    regexStr += ch.replace(/[.+^${}()|\\[\]]/g, '\\$&');
  }
  regexStr += '$';
  try {
    return new RegExp(regexStr, 'i');
  } catch {
    return undefined;
  }
}

function wildcardMatchesSensitiveOrEscapes(pattern: string, workspaceDir?: string): boolean {
  const norm = pattern
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .split(':')[0]
    ?.replace(/[. ]+$/, '') ?? pattern;

  if (
    norm.startsWith('/') ||
    norm.startsWith('~') ||
    /(?:^|\/)\.\.(?:\/|$)/.test(norm) ||
    /^[a-zA-Z]:/.test(norm)
  ) {
    return true;
  }

  // Reject glob patterns exceeding safe bounds fail-closed
  try {
    assertSafeGlobPattern(norm);
  } catch {
    return true;
  }

  // 1) Check canonical sensitive filenames/subpaths even when workspace doesn't contain them on disk
  const re = globPatternToRegex(norm);
  const basenameOnly = norm.includes('/') ? undefined : norm;
  const baseRe = basenameOnly ? globPatternToRegex(basenameOnly) : undefined;
  for (const probe of CANONICAL_SENSITIVE_PROBE_FILES) {
    if (re?.test(probe)) return true;
    const probeBase = probe.split('/').pop() ?? probe;
    if (baseRe?.test(probeBase)) return true;
  }

  // 2) Expand against workspace if available; EVERY matched entry must pass sensitive & workspace checks
  if (workspaceDir) {
    try {
      const canonicalWs = canonicalizePath(workspaceDir);
      const matches = globSync(norm, {
        cwd: canonicalWs,
        dot: true,
        nodir: false,
        follow: false,
        ignore: ['**/node_modules/**', '**/.git/**'],
      });
      for (const relMatch of matches) {
        if (isSensitiveFile(relMatch) || !isPathWithinWorkspace(relMatch, canonicalWs)) {
          return true;
        }
      }
    } catch {
      return true;
    }
  }

  return false;
}

interface ResolvedCommandArg {
  candidates: string[];
  hasUnresolvedVar: boolean;
  hasWildcard: boolean;
}

function resolveCommandArg(rawArg: string): ResolvedCommandArg {
  const unescapedVariants = stripQuotesAndShellEscapes(rawArg);
  const candidateSet = new Set<string>();
  let hasUnresolvedVar = false;
  let hasWildcard = false;

  for (const variant of unescapedVariants) {
    // Handle multi-line tokens (e.g., here-string "@ \n.env\n"@) by testing both whole and non-empty lines
    const pieces = /[\r\n]/.test(variant)
      ? [variant, ...variant.split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean)]
      : [variant];

    for (const piece of pieces) {
      const { expanded, hasUnresolvedVar: unresolved } = expandEnvAndTilde(piece);
      if (unresolved) hasUnresolvedVar = true;
      if (hasGlobWildcard(piece) || hasGlobWildcard(expanded)) hasWildcard = true;

      candidateSet.add(piece);
      candidateSet.add(expanded);

      // Re-run quote/escape stripping post-expansion and also keep ./ and .\ normalized forms
      for (const clean of [expanded, expanded.replace(/^(?:\.[\\/])+/, '')]) {
        if (clean) {
          candidateSet.add(clean);
          const posUnesc = clean.replace(/\\(.)/g, '$1');
          candidateSet.add(posUnesc);
          const slashNormalized = clean.replace(/\\/g, '/');
          candidateSet.add(slashNormalized);
        }
      }
    }
  }

  return {
    candidates: Array.from(candidateSet),
    hasUnresolvedVar,
    hasWildcard,
  };
}

function isOutsideWorkspacePathArg(arg: string, workspaceDir?: string): boolean {
  const { candidates } = resolveCommandArg(arg);
  for (const cand of candidates) {
    if (hasUnsafeWindowsSyntax(cand)) {
      return true;
    }
    if (workspaceDir) {
      // Only enforce POSIX-unescaped outside check on Windows if it starts with / or ~ or ..
      if (!isPathWithinWorkspace(cand, workspaceDir)) {
        return true;
      }
    } else if (
      cand.startsWith('/') ||
      cand.startsWith('\\') ||
      cand.startsWith('~') ||
      /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(cand) ||
      cand.includes('..') ||
      /^[a-zA-Z]:/.test(cand)
    ) {
      return true;
    }
  }
  return false;
}

function isArgSensitive(arg: string, workspaceDir?: string): boolean {
  const resolved = resolveCommandArg(arg);
  for (const cand of resolved.candidates) {
    if (isSensitiveFile(cand)) {
      return true;
    }
    if (workspaceDir && !hasUnsafeWindowsSyntax(cand) && isPathWithinWorkspace(cand, workspaceDir)) {
      try {
        const canonical = canonicalizePath(path.resolve(workspaceDir, cand));
        if (isSensitiveFile(canonical)) {
          return true;
        }
      } catch {
        return true;
      }
    }
  }
  if (resolved.hasWildcard) {
    for (const cand of resolved.candidates) {
      if (hasGlobWildcard(cand) && wildcardMatchesSensitiveOrEscapes(cand, workspaceDir)) {
        return true;
      }
    }
  }
  return false;
}

function extractRawWhitespaceArgs(segment: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!;
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        parts.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current) parts.push(current);
  return parts;
}

function segmentReferencesSensitiveFile(segment: string, workspaceDir?: string): boolean {
  // Inspect both unquoted tokenized args AND raw args (preserving carets/quotes/backticks before stripping)
  const tokenized = tokenizeSegment(segment);
  const rawTokens = extractRawWhitespaceArgs(segment);
  const allArgs = [...tokenized.slice(1), ...rawTokens.slice(1)];

  for (const tok of allArgs) {
    if (tok === '--') continue;
    if (tok.startsWith('-')) {
      const eqIdx = tok.indexOf('=');
      if (eqIdx > 0 && isArgSensitive(tok.slice(eqIdx + 1), workspaceDir)) {
        return true;
      }
      continue;
    }
    if (isArgSensitive(tok, workspaceDir)) {
      return true;
    }
  }
  return false;
}

// Strict safe token character class for auto-ALLOW (Rule 1b):
// zero shell metacharacters, zero backslashes, zero quotes, zero wildcards, zero expansions
const STRICT_SAFE_TOKEN_RE = /^[a-zA-Z0-9._/:@-]+$/;
const STRICT_SPACES_ONLY_RE = /^[a-zA-Z0-9._/:@ -]+$/;

export interface GitSubcommandAllowlist {
  requiresFlag?: string;
  flags: readonly string[];
  valueFlagPrefixes?: readonly string[];
  nextTokenFlags?: readonly string[];
}

export const READ_ONLY_COMMAND_ALLOWLIST = {
  commands: ['ls', 'dir', 'pwd', 'cat', 'type', 'git'] as const,
  flags: {
    pwd: ['-L', '-P', '--logical', '--physical'] as const,
    ls: [
      '-a',
      '-A',
      '-l',
      '-la',
      '-al',
      '-lh',
      '-alh',
      '-1',
      '-h',
      '-r',
      '-t',
      '-S',
      '-F',
      '-d',
      '--all',
      '--almost-all',
      '--human-readable',
      '--classify',
    ] as const,
    dir: ['/a', '/b', '/w', '/o', '/on', '/od', '-l', '-a', '-la'] as const,
    cat: ['-n', '-b', '-s', '-A', '-T', '-E', '--number', '--number-nonblank', '--squeeze-blank'] as const,
    type: ['-n', '-b', '-s', '-A', '-T', '-E', '--number', '--number-nonblank', '--squeeze-blank'] as const,
  },
  gitDeniedFlags: [
    '--output',
    '-o',
    '--ext-diff',
    '--textconv',
    '-c',
    '-C',
    '--exec-path',
    '--git-dir',
    '--work-tree',
    '--no-index',
    '--exec',
    '--config-env',
    '--upload-pack',
    '--receive-pack',
  ] as const,
  gitSubcommands: {
    status: {
      flags: [
        '-s',
        '--short',
        '-b',
        '--branch',
        '-u',
        '--untracked-files',
        '--porcelain',
        '--ignored',
        '--no-renames',
        '--ahead-behind',
        '--no-ahead-behind',
        '--show-stash',
        '-v',
        '--verbose',
        '-z',
      ],
      valueFlagPrefixes: ['--untracked-files=', '--porcelain=', '--ignored=', '-u'],
    },
    diff: {
      flags: [
        '--stat',
        '--numstat',
        '--shortstat',
        '--summary',
        '--name-only',
        '--name-status',
        '--cached',
        '--staged',
        '-U',
        '-p',
        '--patch',
        '--no-patch',
        '-s',
        '--unified',
        '--check',
        '--color',
        '--no-color',
        '--word-diff',
        '-w',
        '--ignore-all-space',
        '-b',
        '--ignore-space-change',
        '--no-renames',
        '-M',
      ],
      valueFlagPrefixes: ['--unified=', '--color=', '-U'],
    },
    log: {
      flags: [
        '--oneline',
        '--stat',
        '--numstat',
        '--shortstat',
        '--name-only',
        '--name-status',
        '-p',
        '--patch',
        '--no-patch',
        '-n',
        '--max-count',
        '--graph',
        '--decorate',
        '--no-decorate',
        '--all',
        '--abbrev-commit',
        '--format',
        '--pretty',
        '--author',
        '--grep',
        '--since',
        '--after',
        '--until',
        '--before',
        '--first-parent',
        '--merges',
        '--no-merges',
        '-S',
        '-G',
      ],
      valueFlagPrefixes: [
        '--max-count=',
        '--format=',
        '--pretty=',
        '--author=',
        '--grep=',
        '--since=',
        '--after=',
        '--until=',
        '--before=',
        '-n',
      ],
      nextTokenFlags: ['-n', '--max-count'],
    },
    show: {
      flags: [
        '--stat',
        '--numstat',
        '--shortstat',
        '--name-only',
        '--name-status',
        '-s',
        '--no-patch',
        '--patch',
        '-p',
        '--oneline',
        '--format',
        '--pretty',
        '-U',
        '--unified',
        '--abbrev-commit',
        '-q',
        '--quiet',
        '--color',
        '--no-color',
      ],
      valueFlagPrefixes: ['--format=', '--pretty=', '--unified=', '--color=', '-U'],
    },
    branch: {
      requiresFlag: '--list',
      flags: [
        '--list',
        '-a',
        '--all',
        '-r',
        '--remotes',
        '-v',
        '-vv',
        '--verbose',
        '--no-color',
        '--color',
        '--abbrev',
        '--format',
        '--sort',
      ],
      valueFlagPrefixes: ['--abbrev=', '--format=', '--sort=', '--color='],
    },
    'rev-parse': {
      flags: [
        '--show-toplevel',
        '--show-prefix',
        '--is-inside-work-tree',
        '--is-bare-repository',
        '--abbrev-ref',
        '--short',
        '--verify',
        '--symbolic-full-name',
        '-q',
        '--quiet',
        '--revs-only',
      ],
      valueFlagPrefixes: ['--abbrev-ref=', '--short='],
    },
  } satisfies Record<string, GitSubcommandAllowlist>,
} as const;

function isNonRelativeOrSpecialReadArg(rawArg: string): boolean {
  const { candidates } = resolveCommandArg(rawArg);
  for (const cand of candidates) {
    const trimmed = cand.trim();
    if (!trimmed || trimmed === '-') return true;
    if (hasUnsafeWindowsSyntax(trimmed)) return true;
    if (
      trimmed.startsWith('/') ||
      trimmed.startsWith('\\') ||
      trimmed.startsWith('~') ||
      /^[a-zA-Z]:/.test(trimmed) ||
      path.isAbsolute(trimmed) ||
      path.win32.isAbsolute(trimmed)
    ) {
      return true;
    }
  }
  return false;
}

function isDeniedGitFlag(arg: string): boolean {
  for (const denied of READ_ONLY_COMMAND_ALLOWLIST.gitDeniedFlags) {
    if (arg === denied) return true;
    if (denied.startsWith('--')) {
      if (arg.startsWith(`${denied}=`)) return true;
    } else if (arg.startsWith(denied)) {
      return true;
    }
  }
  return false;
}

function isAllowedGitFlag(spec: GitSubcommandAllowlist, arg: string): boolean {
  if (spec.flags.includes(arg)) return true;
  if (spec.valueFlagPrefixes) {
    for (const prefix of spec.valueFlagPrefixes) {
      if (arg.startsWith(prefix) && arg.length > prefix.length) {
        return true;
      }
    }
  }
  return false;
}

function evaluateGitArgs(args: string[], workspaceDir?: string): PolicyDecision {
  // Scan ALL args for explicit global/subcommand dangerous flags and push
  let seenDashDash = false;
  let subcommand: string | undefined;
  let subIdx = -1;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') {
      seenDashDash = true;
      continue;
    }
    if (!seenDashDash && isDeniedGitFlag(a)) {
      return 'deny';
    }
    if (!subcommand && !seenDashDash && !a.startsWith('-')) {
      subcommand = a.toLowerCase();
      subIdx = i;
    }
  }

  if (
    subcommand === 'push' ||
    args.some(
      (a, i) =>
        !a.startsWith('-') &&
        a.toLowerCase() === 'push' &&
        (i === 0 || !args[i - 1]?.startsWith('-')),
    )
  ) {
    return 'deny';
  }

  if (!subcommand || !(subcommand in READ_ONLY_COMMAND_ALLOWLIST.gitSubcommands)) {
    return 'ask';
  }

  const spec: GitSubcommandAllowlist =
    READ_ONLY_COMMAND_ALLOWLIST.gitSubcommands[
      subcommand as keyof typeof READ_ONLY_COMMAND_ALLOWLIST.gitSubcommands
    ];

  // If any global flags appeared before the subcommand, do not auto-allow
  if (subIdx > 0) {
    return 'ask';
  }

  const rest = args.slice(subIdx + 1);
  if (spec.requiresFlag && !rest.includes(spec.requiresFlag)) {
    return 'ask';
  }

  let afterDashDash = false;
  let skipNextValue = false;
  let unknownFlag = false;

  for (const a of rest) {
    if (skipNextValue) {
      skipNextValue = false;
      if (isArgSensitive(a, workspaceDir)) return 'deny';
      continue;
    }
    if (a === '--') {
      afterDashDash = true;
      continue;
    }
    if (!afterDashDash && a.startsWith('-')) {
      if (isDeniedGitFlag(a)) return 'deny';
      if (!isAllowedGitFlag(spec, a)) {
        unknownFlag = true;
      }
      if (spec.nextTokenFlags?.includes(a)) {
        skipNextValue = true;
      }
      continue;
    }

    // Check rev:path forms like HEAD:.env or HEAD:../../etc/passwd
    const colonIdx = a.indexOf(':');
    if (colonIdx > 0 && !/^[a-zA-Z]:/.test(a)) {
      const targetAfterColon = a.slice(colonIdx + 1);
      if (
        isArgSensitive(targetAfterColon, workspaceDir) ||
        isOutsideWorkspacePathArg(targetAfterColon, workspaceDir)
      ) {
        return 'deny';
      }
    }

    if (isArgSensitive(a, workspaceDir)) return 'deny';
    if (
      (afterDashDash || a.includes('/') || a.includes('\\') || a.includes('..')) &&
      isOutsideWorkspacePathArg(a, workspaceDir)
    ) {
      return 'deny';
    }
  }

  return unknownFlag ? 'ask' : 'allow';
}

function checkStrictReadOnlyGrammar(segment: string, workspaceDir?: string): PolicyDecision {
  const trimmed = segment.trim();
  if (!trimmed || !STRICT_SPACES_ONLY_RE.test(trimmed)) {
    return 'ask';
  }

  const tokens = trimmed.split(/ +/).filter(Boolean);
  if (tokens.length === 0 || tokens.some((t) => !STRICT_SAFE_TOKEN_RE.test(t))) {
    return 'ask';
  }

  const cmd = tokens[0]!.toLowerCase();
  const args = tokens.slice(1);

  if (cmd === 'pwd') {
    const allowed = READ_ONLY_COMMAND_ALLOWLIST.flags.pwd as readonly string[];
    return args.every((a) => allowed.includes(a)) ? 'allow' : 'ask';
  }

  if (cmd === 'ls' || cmd === 'dir') {
    const allowedFlags = READ_ONLY_COMMAND_ALLOWLIST.flags[cmd] as readonly string[];
    let hasUnknownFlag = false;
    for (const arg of args) {
      if (cmd === 'dir' && arg.startsWith('/')) {
        if (!allowedFlags.includes(arg.toLowerCase())) {
          if (isArgSensitive(arg, workspaceDir) || isOutsideWorkspacePathArg(arg, workspaceDir)) {
            return 'deny';
          }
          hasUnknownFlag = true;
        }
        continue;
      }
      if (arg.startsWith('-')) {
        if (!allowedFlags.includes(arg)) hasUnknownFlag = true;
        continue;
      }
      if (isArgSensitive(arg, workspaceDir) || isOutsideWorkspacePathArg(arg, workspaceDir)) {
        return 'deny';
      }
    }
    return hasUnknownFlag ? 'ask' : 'allow';
  }

  if (cmd === 'git') {
    return evaluateGitArgs(args, workspaceDir);
  }

  if (cmd === 'cat' || cmd === 'type') {
    const allowedFlags = READ_ONLY_COMMAND_ALLOWLIST.flags[cmd] as readonly string[];
    const fileArgs: string[] = [];
    let hasUnknownFlag = false;
    for (const arg of args) {
      if (arg === '-') {
        return 'deny';
      }
      if (arg.startsWith('-')) {
        if (!allowedFlags.includes(arg)) hasUnknownFlag = true;
        continue;
      }
      fileArgs.push(arg);
    }
    if (fileArgs.length === 0) return 'ask';
    for (const fileArg of fileArgs) {
      if (
        isNonRelativeOrSpecialReadArg(fileArg) ||
        isArgSensitive(fileArg, workspaceDir) ||
        isOutsideWorkspacePathArg(fileArg, workspaceDir)
      ) {
        return 'deny';
      }
    }
    return hasUnknownFlag ? 'ask' : 'allow';
  }

  return 'ask';
}

function isReadOnlySegmentAllowed(segment: string, workspaceDir?: string): PolicyDecision {
  const tokens = tokenizeSegment(segment);
  if (tokens.length === 0) return 'ask';

  const cmd = tokens[0]!.toLowerCase();
  const baseCmd = cmd.split(/[\\/]/).pop() ?? cmd;
  const args = tokens.slice(1);

  if (segmentReferencesSensitiveFile(segment, workspaceDir)) {
    return 'deny';
  }

  if (baseCmd === 'git') {
    const gitDecision = evaluateGitArgs(args, workspaceDir);
    if (gitDecision === 'deny' || gitDecision === 'block') {
      return gitDecision;
    }
    if (gitDecision === 'ask') {
      return 'ask';
    }
  }

  if (baseCmd === 'ls' || baseCmd === 'dir') {
    const fileArgs = args.filter((a) => !a.startsWith('-'));
    for (const fileArg of fileArgs) {
      if (isArgSensitive(fileArg, workspaceDir) || isOutsideWorkspacePathArg(fileArg, workspaceDir)) {
        return 'deny';
      }
    }
  }

  if (
    baseCmd === 'cat' ||
    baseCmd === 'type' ||
    baseCmd === 'get-content' ||
    baseCmd === 'gc'
  ) {
    for (const arg of args) {
      if (arg === '-') {
        return 'deny';
      }
      if (arg.startsWith('-')) continue;
      if (
        isNonRelativeOrSpecialReadArg(arg) ||
        isArgSensitive(arg, workspaceDir) ||
        isOutsideWorkspacePathArg(arg, workspaceDir)
      ) {
        return 'deny';
      }
    }
    if (baseCmd === 'get-content' || baseCmd === 'gc') {
      return 'ask';
    }
  }

  // Strict grammar path required to reach 'allow'
  return checkStrictReadOnlyGrammar(segment, workspaceDir);
}

const DECISION_RANK: Record<PolicyDecision, number> = {
  allow: 0,
  ask: 1,
  deny: 2,
  block: 3,
};

function decisionRank(decision: PolicyDecision): number {
  return DECISION_RANK[decision];
}

const BUILTIN_SAFE_GIT_TOOLS = new Set([
  'git_status',
  'git_diff',
  'git_log',
  'git_branch',
]);

export interface PolicyEngineOptions {
  trustedDirectory?: boolean;
}

export class PolicyEngine {
  private rules: PolicyRule[] = [];
  private loadedFiles: string[] = [];
  private trustedDirectory: boolean;

  constructor(options?: PolicyEngineOptions) {
    this.trustedDirectory = options?.trustedDirectory ?? true;
  }

  setTrustedDirectory(trusted: boolean): void {
    this.trustedDirectory = trusted;
  }

  isTrustedDirectory(): boolean {
    return this.trustedDirectory;
  }

  static fromWorkspace(options: {
    workspaceDir?: string;
    configDir?: string;
    userPolicyPath?: string;
    trustedDirectory?: boolean;
  }): PolicyEngine {
    const engine = new PolicyEngine({ trustedDirectory: options.trustedDirectory });
    engine.loadPolicyFiles(options);
    return engine;
  }

  loadPolicyFiles(options: {
    workspaceDir?: string;
    configDir?: string;
    userPolicyPath?: string;
    trustedDirectory?: boolean;
  }): void {
    if (options.trustedDirectory !== undefined) {
      this.trustedDirectory = options.trustedDirectory;
    }
    const { rules, loadedFiles } = loadMergedPolicyRules(options);
    this.loadedFiles = loadedFiles;
    for (const r of rules) {
      this.addYamlRule(r);
    }
  }

  getLoadedPolicyFiles(): readonly string[] {
    return this.loadedFiles;
  }

  addYamlRule(rule: LoadedPolicyRule): void {
    this.rules.push({
      tool: rule.tool,
      pattern: rule.pattern ?? rule.command ?? rule.path ?? rule.argument ?? '',
      command: rule.command,
      path: rule.path,
      argument: rule.argument,
      decision: rule.action,
      reason:
        rule.reason ||
        `Matched ${rule.source} policy rule #${rule.ruleIndex}${rule.filePath ? ` (${rule.filePath})` : ''}`,
      source: rule.source,
      filePath: rule.filePath,
      ruleIndex: rule.ruleIndex,
    });
  }

  addRule(rule: PolicyRule): void {
    this.rules.push({
      ...rule,
      source: rule.source ?? 'programmatic',
    });
  }

  getRules(): readonly PolicyRule[] {
    return this.rules;
  }

  private doesRuleMatch(
    rule: PolicyRule,
    toolName: string,
    fields: { command?: string; path?: string; argument: string; target: string },
  ): boolean {
    if (rule.tool && !matchesToolSelector(rule.tool, toolName)) {
      return false;
    }

    if (rule.command !== undefined) {
      if (fields.command === undefined) return false;
      if (!matchesPolicyPattern(rule.command, fields.command)) return false;
    }

    if (rule.path !== undefined) {
      if (fields.path === undefined) return false;
      if (!matchesPolicyPattern(rule.path, fields.path, { isPath: true })) return false;
    }

    if (rule.argument !== undefined) {
      if (!matchesPolicyPattern(rule.argument, fields.argument)) return false;
    }

    if (typeof rule.pattern === 'string') {
      if (rule.pattern !== '' && !matchesPolicyPattern(rule.pattern, fields.target)) {
        return false;
      }
    } else if (!rule.pattern.test(fields.target)) {
      return false;
    }

    return true;
  }

  private matchCustomRules(
    toolName: string,
    fields: { command?: string; path?: string; argument: string; target: string },
    scope: 'non-project' | 'project' | 'all' = 'non-project',
  ): PolicyRule | undefined {
    for (const rule of this.rules) {
      if (scope === 'non-project' && rule.source === 'project') continue;
      if (scope === 'project' && rule.source !== 'project') continue;
      if (this.doesRuleMatch(rule, toolName, fields)) {
        return rule;
      }
    }
    return undefined;
  }

  private findTighteningProjectRule(
    toolName: string,
    fieldsList: Array<{ command?: string; path?: string; argument: string; target: string }>,
    currentDecision: PolicyDecision,
    baseExplicit?: boolean,
  ): PolicyRule | undefined {
    let bestRule: PolicyRule | undefined;
    let bestRank = decisionRank(currentDecision);
    for (const rule of this.rules) {
      if (rule.source !== 'project') continue;
      const rRank = decisionRank(rule.decision);
      const sharpensDefaultAsk =
        !baseExplicit && rule.decision === currentDecision && rule.decision !== 'allow' && !bestRule;
      if (rRank <= bestRank && !sharpensDefaultAsk) continue;
      for (const fields of fieldsList) {
        if (this.doesRuleMatch(rule, toolName, fields)) {
          bestRule = rule;
          bestRank = rRank;
          break;
        }
      }
    }
    return bestRule;
  }

  private applyProjectTightening(
    base: PolicyEvaluationResult,
    toolName: string,
    fieldsList: Array<{ command?: string; path?: string; argument: string; target: string }>,
  ): PolicyEvaluationResult {
    const stricter = this.findTighteningProjectRule(
      toolName,
      fieldsList,
      base.decision,
      base.explicitRule,
    );
    if (!stricter) {
      return base;
    }
    return {
      ...base,
      decision: stricter.decision,
      reason: stricter.reason,
      source: 'project',
      explicitRule: true,
      matchedRule: stricter,
      loadedPolicyFiles: this.loadedFiles,
    };
  }

  private evaluateBaseCommandWithDetails(
    command: string,
    parsed: ParsedCommand,
    workspaceDir?: string,
  ): PolicyEvaluationResult {
    const trimmed = command.trim();
    const fullFields = {
      command: trimmed,
      argument: trimmed,
      target: trimmed,
    };

    const hasAmbiguousSyntax =
      parsed.unclosedQuote ||
      parsed.hasSubshell ||
      parsed.hasWrapper ||
      parsed.hasRedirection ||
      parsed.hasAmbiguity;

    // Check explicit non-project custom / user YAML rules (first match wins)
    const customRule = this.matchCustomRules('execute_command', fullFields, 'non-project');
    if (customRule) {
      const isCompoundOrAmbiguous = parsed.segments.length > 1 || hasAmbiguousSyntax;

      if (customRule.decision !== 'allow' || !isCompoundOrAmbiguous) {
        return {
          decision: customRule.decision,
          reason: customRule.reason,
          source: customRule.source ?? 'programmatic',
          explicitRule: true,
          matchedRule: customRule,
          segments: parsed.segments,
          loadedPolicyFiles: this.loadedFiles,
        };
      }

      if (!hasAmbiguousSyntax) {
        let compoundDecision: PolicyDecision = 'allow';
        for (const seg of parsed.segments) {
          const segRule = this.matchCustomRules(
            'execute_command',
            { command: seg, argument: seg, target: seg },
            'non-project',
          );
          if (segRule) {
            if (segRule.decision === 'deny' || segRule.decision === 'block') {
              return {
                decision: segRule.decision,
                reason: segRule.reason,
                source: segRule.source ?? 'programmatic',
                explicitRule: true,
                matchedRule: segRule,
                segments: parsed.segments,
                loadedPolicyFiles: this.loadedFiles,
              };
            }
            if (segRule.decision === 'ask') {
              compoundDecision = 'ask';
            }
          } else if (isReadOnlySegmentAllowed(seg, workspaceDir) !== 'allow') {
            compoundDecision = 'ask';
          }
        }
        return {
          decision: compoundDecision,
          reason:
            compoundDecision === 'allow'
              ? customRule.reason
              : 'Compound command contains segments requiring approval.',
          source: compoundDecision === 'allow' ? (customRule.source ?? 'programmatic') : 'default',
          explicitRule: compoundDecision === 'allow',
          matchedRule: compoundDecision === 'allow' ? customRule : undefined,
          segments: parsed.segments,
          loadedPolicyFiles: this.loadedFiles,
        };
      }
    }

    // Evaluate every segment first so explicit/safety deny & block always win over ask
    let segmentOutcome: PolicyDecision = 'allow';
    for (const seg of parsed.segments) {
      const segRule = this.matchCustomRules(
        'execute_command',
        { command: seg, argument: seg, target: seg },
        'non-project',
      );
      const segDecision = segRule ? segRule.decision : isReadOnlySegmentAllowed(seg, workspaceDir);
      if (segDecision === 'block') {
        return {
          decision: 'block',
          reason: segRule?.reason ?? 'Segment blocked by policy.',
          source: segRule?.source ?? 'safety',
          segments: parsed.segments,
          loadedPolicyFiles: this.loadedFiles,
        };
      }
      if (segDecision === 'deny') {
        return {
          decision: 'deny',
          reason: segRule?.reason ?? `Command segment "${seg}" denied by policy.`,
          source: segRule?.source ?? 'safety',
          segments: parsed.segments,
          loadedPolicyFiles: this.loadedFiles,
        };
      }
      if (segDecision === 'ask') {
        segmentOutcome = 'ask';
      }
    }

    if (hasAmbiguousSyntax || parsed.segments.length !== 1) {
      return {
        decision: 'ask',
        reason: hasAmbiguousSyntax
          ? `Command contains ambiguous or non-trivial shell syntax (${parsed.ambiguityReasons.join(', ') || 'wrapper/redirection/subshell'}).`
          : 'Compound commands default to ask policy.',
        source: 'default',
        segments: parsed.segments,
        loadedPolicyFiles: this.loadedFiles,
      };
    }

    // Rule 1b strict auto-ALLOW path: entire trimmed command must satisfy strict grammar (no metacharacters)
    const strictDecision = segmentOutcome === 'allow'
      ? checkStrictReadOnlyGrammar(trimmed, workspaceDir)
      : segmentOutcome;

    return {
      decision: strictDecision,
      reason:
        strictDecision === 'allow'
          ? 'Command strictly matches the read-only allowlist grammar with no metacharacters.'
          : 'Default bash/command policy is ask unless read-only or explicitly allowed.',
      source: 'default',
      segments: parsed.segments,
      loadedPolicyFiles: this.loadedFiles,
    };
  }

  private evaluateCommandWithDetails(
    command: string,
    workspaceDir?: string,
  ): PolicyEvaluationResult {
    const trimmed = command.trim();
    if (!trimmed) {
      return {
        decision: 'ask',
        reason: 'Empty command defaults to ask.',
        source: 'default',
        loadedPolicyFiles: this.loadedFiles,
      };
    }

    const parsed = splitCommandSegments(trimmed);
    if (/[\t\r\n\0]/.test(command)) {
      parsed.hasAmbiguity = true;
      if (!parsed.ambiguityReasons.includes('control-or-tab')) {
        parsed.ambiguityReasons.push('control-or-tab');
      }
    }
    if (parsed.segments.length === 0) {
      return {
        decision: 'ask',
        reason: 'Command could not be segmented cleanly.',
        source: 'default',
        segments: parsed.segments,
        loadedPolicyFiles: this.loadedFiles,
      };
    }

    // Critical safety checks (segments + line-continuation-joined view) never bypassable by YAML allow rules
    const joinedContinuations = trimmed.replace(/(?:\\|\^|`)\r?\n/g, ' ');
    for (const candidate of [...parsed.segments, joinedContinuations]) {
      const critReason = matchCriticalCommand(candidate);
      if (critReason) {
        return {
          decision: 'block',
          reason: critReason,
          source: 'safety',
          segments: parsed.segments,
          loadedPolicyFiles: this.loadedFiles,
        };
      }
    }

    if (/(?:^|\s|;|&|\|)cd\s+(?:\.\.|\/|~|[a-zA-Z]:\\)/.test(command)) {
      return {
        decision: 'block',
        reason: 'Command attempts to change directory outside workspace.',
        source: 'safety',
        segments: parsed.segments,
        loadedPolicyFiles: this.loadedFiles,
      };
    }

    for (const seg of parsed.segments) {
      if (segmentReferencesSensitiveFile(seg, workspaceDir)) {
        return {
          decision: 'deny',
          reason: 'Command references a sensitive file.',
          source: 'safety',
          segments: parsed.segments,
          loadedPolicyFiles: this.loadedFiles,
        };
      }
    }

    for (const target of parsed.redirectionTargets) {
      const resolvedTarget = resolveCommandArg(target);
      if (
        resolvedTarget.candidates.some((cand) => isSelfModificationDeniedWritePath(cand, workspaceDir)) ||
        isArgSensitive(target, workspaceDir) ||
        isOutsideWorkspacePathArg(target, workspaceDir)
      ) {
        return {
          decision: 'deny',
          reason: `Redirection target "${target}" is protected by self-modification guard, sensitive, or outside workspace.`,
          source: 'safety',
          segments: parsed.segments,
          loadedPolicyFiles: this.loadedFiles,
        };
      }
    }

    const riskRedirTargets = parsed.redirectionTargets.filter((target) =>
      resolveCommandArg(target).candidates.some((cand) => isCodeExecutionRiskWritePath(cand)),
    );

    let base = this.evaluateBaseCommandWithDetails(command, parsed, workspaceDir);
    if (riskRedirTargets.length > 0 && base.decision === 'allow') {
      base = {
        ...base,
        decision: 'ask',
        reason: `Redirection to "${riskRedirTargets.join(', ')}" can execute code later and requires approval.`,
        explicitRule: true,
        source: 'safety',
      };
    } else if (riskRedirTargets.length > 0 && base.decision === 'ask') {
      base = {
        ...base,
        explicitRule: true,
        reason: `Redirection to "${riskRedirTargets.join(', ')}" can execute code later and requires approval.`,
      };
    }

    const hasGitSegment = parsed.segments.some((seg) => {
      const firstTok = tokenizeSegment(seg)[0]?.toLowerCase();
      const baseTok = firstTok?.split(/[\\/]/).pop();
      return baseTok === 'git' || baseTok === 'git.exe';
    });

    if (hasGitSegment && workspaceDir) {
      const gitConfigReport = detectUnsafeGitRepoConfig(workspaceDir);
      if (gitConfigReport.hasUnsafeConfig && (base.decision === 'allow' || base.decision === 'ask')) {
        base = {
          ...base,
          decision: 'ask',
          reason: `Repository .git/config defines git drivers or hooks (${gitConfigReport.findings.join(', ')}); explicit approval required.`,
          explicitRule: true,
          source: 'safety',
        };
      }
    }

    if (!this.trustedDirectory && base.decision === 'allow' && hasGitSegment) {
      base = {
        ...base,
        decision: 'ask',
        reason: 'Git commands require explicit approval in an untrusted directory.',
        explicitRule: true,
        source: 'safety',
      };
    }

    const projectFields = [
      { command: trimmed, argument: trimmed, target: trimmed },
      ...parsed.segments.map((seg) => ({ command: seg, argument: seg, target: seg })),
    ];
    // Project policy may ONLY tighten (allow -> ask/deny/block, ask -> deny/block)
    return this.applyProjectTightening(base, 'execute_command', projectFields);
  }

  evaluateInputWithExplanation(
    toolName: string,
    input: unknown,
    workspaceDir?: string,
    toolObj?: Tool,
    options?: { injectionTainted?: boolean },
  ): PolicyEvaluationResult {
    const inputObj = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const commandStr = typeof inputObj.command === 'string' ? inputObj.command : undefined;
    const pathStr = typeof inputObj.path === 'string' ? inputObj.path : undefined;
    const cwdStr = typeof inputObj.cwd === 'string' ? inputObj.cwd : undefined;
    const urlStr = typeof inputObj.url === 'string' ? inputObj.url : undefined;
    const argumentStr =
      commandStr ?? pathStr ?? urlStr ?? (typeof input === 'string' ? input : JSON.stringify(inputObj));
    const targetStr = commandStr ?? pathStr ?? urlStr ?? argumentStr ?? toolName;

    const isWriteTool =
      toolName === 'write_file' || toolName === 'edit_file' || toolName === 'create_file';

    // Sensitive file safety invariant applies even before custom rules
    if (pathStr && isSensitiveFile(pathStr)) {
      return {
        decision: 'deny',
        reason: `Path "${pathStr}" is a sensitive file protected by policy.`,
        source: 'safety',
        loadedPolicyFiles: this.loadedFiles,
      };
    }

    // Self-modification guard: deny writes to .git/**, .yukt/**, and ~/.yukt/**
    if (isWriteTool && pathStr && isSelfModificationDeniedWritePath(pathStr, workspaceDir)) {
      return {
        decision: 'deny',
        reason: `Write to "${pathStr}" is denied by self-modification guard (.git/.yukt protection).`,
        source: 'safety',
        loadedPolicyFiles: this.loadedFiles,
      };
    }

    // Workspace containment and canonical target sensitivity checks (parity for path and cwd)
    for (const candidatePath of [pathStr, cwdStr]) {
      if (!candidatePath || !workspaceDir) continue;
      try {
        const resolved = resolveSafePath(candidatePath, workspaceDir, { allowSensitive: true });
        if (isSensitiveFile(candidatePath) || isSensitiveFile(resolved)) {
          return {
            decision: 'deny',
            reason: `Path "${candidatePath}" is a sensitive file protected by policy.`,
            source: 'safety',
            loadedPolicyFiles: this.loadedFiles,
          };
        }
      } catch (err) {
        return {
          decision: 'block',
          reason:
            err instanceof Error
              ? err.message
              : 'Path traverses outside the workspace directory.',
          source: 'safety',
          loadedPolicyFiles: this.loadedFiles,
        };
      }
    }

    const finalize = (res: PolicyEvaluationResult): PolicyEvaluationResult => {
      if (
        options?.injectionTainted &&
        res.decision === 'allow' &&
        isPrivilegedToolForPolicy(toolName, toolObj)
      ) {
        return {
          ...res,
          decision: 'ask',
          reason: 'Prompt injection detected earlier in session; auto-approval disabled.',
          source: 'safety',
          explicitRule: true,
        };
      }
      return res;
    };

    if (toolName === 'execute_command' && commandStr !== undefined) {
      return finalize(this.evaluateCommandWithDetails(commandStr, workspaceDir));
    }

    const fields = {
      command: commandStr,
      path: pathStr,
      argument: argumentStr,
      target: targetStr,
    };

    // Writes to code-execution-capable files always require approval (can execute code later)
    if (isWriteTool && pathStr && isCodeExecutionRiskWritePath(pathStr)) {
      const nonProjectMatch = this.matchCustomRules(toolName, fields, 'non-project');
      const strictBase: PolicyEvaluationResult =
        nonProjectMatch && (nonProjectMatch.decision === 'deny' || nonProjectMatch.decision === 'block')
          ? {
              decision: nonProjectMatch.decision,
              reason: nonProjectMatch.reason,
              source: nonProjectMatch.source ?? 'programmatic',
              explicitRule: true,
              matchedRule: nonProjectMatch,
              loadedPolicyFiles: this.loadedFiles,
            }
          : {
              decision: 'ask',
              reason: `Write to "${pathStr}" can execute code later and always requires approval.`,
              source: 'safety',
              explicitRule: true,
              loadedPolicyFiles: this.loadedFiles,
            };
      return finalize(this.applyProjectTightening(strictBase, toolName, [fields]));
    }
    const matchedRule = this.matchCustomRules(toolName, fields, 'non-project');
    let base: PolicyEvaluationResult;
    const isGitTool = BUILTIN_SAFE_GIT_TOOLS.has(toolName) || toolName === 'git_commit';
    const unsafeGitConfig =
      isGitTool && workspaceDir ? detectUnsafeGitRepoConfig(workspaceDir) : undefined;

    if (matchedRule) {
      base = {
        decision: matchedRule.decision,
        reason: matchedRule.reason,
        source: matchedRule.source ?? 'programmatic',
        explicitRule: true,
        matchedRule,
        loadedPolicyFiles: this.loadedFiles,
      };
    } else if (BUILTIN_DENY_TOOLS.has(toolName)) {
      base = {
        decision: 'deny',
        reason: `${toolName} is denied by default policy.`,
        source: 'default',
        loadedPolicyFiles: this.loadedFiles,
      };
    } else if (toolName.startsWith('mcp__')) {
      base = {
        decision: 'ask',
        reason: 'MCP tools require approval by default.',
        source: 'default',
        loadedPolicyFiles: this.loadedFiles,
      };
    } else if (BUILTIN_ASK_TOOLS.has(toolName)) {
      base = {
        decision: 'ask',
        reason: `${toolName} defaults to ask policy.`,
        source: 'default',
        loadedPolicyFiles: this.loadedFiles,
      };
    } else if (BUILTIN_SAFE_TOOLS.has(toolName)) {
      if (toolObj?.policy.riskLevel === 'critical') {
        base = {
          decision: 'block',
          reason: 'Critical risk tool blocked by policy.',
          source: 'safety',
          loadedPolicyFiles: this.loadedFiles,
        };
      } else if (!this.trustedDirectory && BUILTIN_SAFE_GIT_TOOLS.has(toolName)) {
        base = {
          decision: 'ask',
          reason: `${toolName} requires explicit approval in an untrusted directory.`,
          source: 'safety',
          explicitRule: true,
          loadedPolicyFiles: this.loadedFiles,
        };
      } else {
        base = {
          decision: 'allow',
          reason: 'Built-in read-only/workspace tool allowed by default policy.',
          source: 'default',
          loadedPolicyFiles: this.loadedFiles,
        };
      }
    } else {
      // Default deny for unknown tools
      base = {
        decision: 'deny',
        reason: `Unknown tool "${toolName}" is denied by default policy (add an explicit rule in policy.yaml to allow or ask).`,
        source: 'default',
        loadedPolicyFiles: this.loadedFiles,
      };
    }

    if (unsafeGitConfig?.hasUnsafeConfig && (base.decision === 'allow' || base.decision === 'ask')) {
      base = {
        ...base,
        decision: 'ask',
        reason: `Repository .git/config defines git drivers or hooks (${unsafeGitConfig.findings.join(', ')}); explicit approval required.`,
        source: 'safety',
        explicitRule: true,
      };
    }

    // Project policy may ONLY tighten (allow -> ask/deny/block, ask -> deny/block)
    return finalize(this.applyProjectTightening(base, toolName, [fields]));
  }

  evaluateToolPolicy(params: {
    toolName: string;
    input: unknown;
    workspaceDir?: string;
    toolObj?: Tool;
    injectionTainted?: boolean;
  }): UnifiedPolicyEvaluationResult {
    const res = this.evaluateInputWithExplanation(
      params.toolName,
      params.input,
      params.workspaceDir,
      params.toolObj,
      { injectionTainted: params.injectionTainted },
    );
    return {
      ...res,
      forceAskFromPolicy: Boolean(res.explicitRule && res.decision === 'ask'),
      allowBypassedDefaultAsk: Boolean(res.explicitRule && res.decision === 'allow'),
    };
  }

  evaluateWithReason(
    tool: Tool,
    input: unknown,
    workspaceDir?: string,
  ): PolicyEvaluationResult {
    return this.evaluateToolPolicy({
      toolName: tool.name,
      input,
      workspaceDir,
      toolObj: tool,
    });
  }

  evaluate(tool: Tool, input: unknown, workspaceDir?: string): PolicyDecision {
    return this.evaluateWithReason(tool, input, workspaceDir).decision;
  }

  evaluateCommand(command: string, workspaceDir?: string): PolicyDecision {
    return this.evaluateCommandWithDetails(command, workspaceDir).decision;
  }
}
