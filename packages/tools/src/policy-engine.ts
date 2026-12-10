import { Tool } from './types.js';
import { isPathWithinWorkspace, isSensitiveFile } from './filesystem/path-security.js';

export type PolicyDecision = 'allow' | 'ask' | 'deny' | 'block';

export interface PolicyRule {
  tool?: string;
  pattern: string | RegExp;
  decision: PolicyDecision;
  reason: string;
}

export interface ParsedCommand {
  segments: string[];
  hasSubshell: boolean;
  hasWrapper: boolean;
  hasRedirection: boolean;
  redirectionTargets: string[];
  unclosedQuote: boolean;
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

function extractRedirectionTargets(segment: string): string[] {
  const targets: string[] = [];
  const re = /(?:^|\s)(?:\d*>>?|&>)\s*("[^"]+"|'[^']+'|[^\s;|&]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(segment)) !== null) {
    const raw = match[1] ?? '';
    const unquoted =
      (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))
        ? raw.slice(1, -1)
        : raw;
    if (unquoted) targets.push(unquoted);
  }
  return targets;
}

/**
 * Splits a shell command string into individual command segments across `;`, `&&`, `||`, `|`, `&`,
 * newlines, and extracts nested subshell (`$(...)`, backticks) and shell-wrapper inner commands.
 */
export function splitCommandSegments(command: string): ParsedCommand {
  const rawSegments: string[] = [];
  const nestedCommands: string[] = [];
  const redirectionTargets: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  let escape = false;
  let hasSubshell = false;
  let hasWrapper = false;
  let hasRedirection = false;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    const next = command[i + 1];

    if (escape) {
      current += ch;
      escape = false;
      continue;
    }

    if (ch === '\\' && quote !== "'" && (next === '"' || next === "'" || next === '\\')) {
      escape = true;
      current += ch;
      continue;
    }

    if (quote === "'") {
      if (ch === "'") quote = null;
      current += ch;
      continue;
    }

    // Backticks execute even inside double quotes
    if (ch === '`') {
      hasSubshell = true;
      const end = command.indexOf('`', i + 1);
      if (end === -1) {
        return {
          segments: [command.trim()].filter(Boolean),
          hasSubshell: true,
          hasWrapper,
          hasRedirection,
          redirectionTargets,
          unclosedQuote: true,
        };
      }
      nestedCommands.push(command.slice(i + 1, end));
      current += command.slice(i, end + 1);
      i = end;
      continue;
    }

    // $(...) executes even inside double quotes
    if (ch === '$' && next === '(') {
      hasSubshell = true;
      let depth = 1;
      let j = i + 2;
      while (j < command.length && depth > 0) {
        if (command[j] === '(') depth++;
        else if (command[j] === ')') depth--;
        j++;
      }
      if (depth !== 0) {
        return {
          segments: [command.trim()].filter(Boolean),
          hasSubshell: true,
          hasWrapper,
          hasRedirection,
          redirectionTargets,
          unclosedQuote: true,
        };
      }
      nestedCommands.push(command.slice(i + 2, j - 1));
      current += command.slice(i, j);
      i = j - 1;
      continue;
    }

    if (quote === '"') {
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
    }

    if (ch === '>') {
      hasRedirection = true;
    }

    if (ch === ';' || ch === '\n' || ch === '\r') {
      if (current.trim()) rawSegments.push(current.trim());
      current = '';
      continue;
    }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (current.trim()) rawSegments.push(current.trim());
      current = '';
      i++;
      continue;
    }
    if (ch === '|' || ch === '&') {
      if (current.trim()) rawSegments.push(current.trim());
      current = '';
      continue;
    }

    current += ch;
  }

  if (current.trim()) {
    rawSegments.push(current.trim());
  }

  const segments: string[] = [...rawSegments];
  for (const seg of rawSegments) {
    redirectionTargets.push(...extractRedirectionTargets(seg));
    const wrapped = extractWrappedInnerCommand(seg);
    if (wrapped.isWrapper) {
      hasWrapper = true;
      if (wrapped.inner) {
        nestedCommands.push(wrapped.inner);
      }
    }
  }

  for (const nested of nestedCommands) {
    const parsedNested = splitCommandSegments(nested);
    segments.push(...parsedNested.segments);
    redirectionTargets.push(...parsedNested.redirectionTargets);
    if (parsedNested.hasRedirection) hasRedirection = true;
    if (parsedNested.hasWrapper) hasWrapper = true;
    if (parsedNested.hasSubshell) hasSubshell = true;
    if (parsedNested.unclosedQuote) {
      return {
        segments,
        hasSubshell,
        hasWrapper,
        hasRedirection,
        redirectionTargets,
        unclosedQuote: true,
      };
    }
  }

  return {
    segments,
    hasSubshell,
    hasWrapper,
    hasRedirection,
    redirectionTargets,
    unclosedQuote: quote !== null,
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

function isOutsideWorkspacePathArg(arg: string, workspaceDir?: string): boolean {
  if (workspaceDir) {
    return !isPathWithinWorkspace(arg, workspaceDir);
  }
  return (
    arg.startsWith('/') ||
    arg.startsWith('\\') ||
    arg.startsWith('~') ||
    arg.includes('..') ||
    /^[a-zA-Z]:/.test(arg)
  );
}

function segmentReferencesSensitiveFile(segment: string): boolean {
  const tokens = tokenizeSegment(segment);
  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok === '--') continue;
    if (tok.startsWith('-')) {
      const eqIdx = tok.indexOf('=');
      if (eqIdx > 0 && isSensitiveFile(tok.slice(eqIdx + 1))) {
        return true;
      }
      continue;
    }
    if (isSensitiveFile(tok)) {
      return true;
    }
  }
  return false;
}

function isReadOnlySegmentAllowed(segment: string, workspaceDir?: string): PolicyDecision {
  const tokens = tokenizeSegment(segment);
  if (tokens.length === 0) return 'ask';

  const cmd = tokens[0]!.toLowerCase();
  const args = tokens.slice(1);

  if (segmentReferencesSensitiveFile(segment)) {
    return 'deny';
  }

  if (cmd === 'pwd') {
    return args.every((a) => a.startsWith('-')) ? 'allow' : 'ask';
  }

  if (cmd === 'ls' || cmd === 'dir') {
    for (const arg of args) {
      if (arg.startsWith('-')) continue;
      if (isOutsideWorkspacePathArg(arg, workspaceDir)) {
        return 'deny';
      }
    }
    return 'allow';
  }

  if (cmd === 'git') {
    const sub = args[0]?.toLowerCase();
    if (sub === 'status' || sub === 'diff' || sub === 'log') {
      const rest = args.slice(1);
      const unsafeFlags = ['--ext-diff', '--exec', '--output', '-c'];
      if (rest.some((a) => unsafeFlags.some((u) => a === u || a.startsWith(`${u}=`)))) {
        return 'ask';
      }
      let afterDashDash = false;
      for (const a of rest) {
        if (a === '--') {
          afterDashDash = true;
          continue;
        }
        if (!afterDashDash && a.startsWith('-')) continue;
        if (isSensitiveFile(a)) return 'deny';
        if ((afterDashDash || a.includes('/') || a.includes('\\') || a.includes('..')) && isOutsideWorkspacePathArg(a, workspaceDir)) {
          return 'deny';
        }
      }
      return 'allow';
    }
    return 'ask';
  }

  if (cmd === 'cat' || cmd === 'type') {
    const fileArgs = args.filter((a) => !a.startsWith('-'));
    if (fileArgs.length === 0) return 'ask';
    for (const fileArg of fileArgs) {
      if (isSensitiveFile(fileArg) || isOutsideWorkspacePathArg(fileArg, workspaceDir)) {
        return 'deny';
      }
    }
    return 'allow';
  }

  if (cmd === 'get-content' || cmd === 'gc') {
    const fileArgs = args.filter((a) => !a.startsWith('-'));
    for (const fileArg of fileArgs) {
      if (isSensitiveFile(fileArg) || isOutsideWorkspacePathArg(fileArg, workspaceDir)) {
        return 'deny';
      }
    }
    return 'ask';
  }

  return 'ask';
}

export class PolicyEngine {
  private rules: PolicyRule[] = [];

  addRule(rule: PolicyRule): void {
    this.rules.push(rule);
  }

  getRules(): readonly PolicyRule[] {
    return this.rules;
  }

  private matchCustomRules(toolName: string, targetValue: string): PolicyRule | undefined {
    for (const rule of this.rules) {
      if (rule.tool && rule.tool !== toolName) continue;
      if (typeof rule.pattern === 'string') {
        if (targetValue.includes(rule.pattern)) return rule;
      } else if (rule.pattern.test(targetValue)) {
        return rule;
      }
    }
    return undefined;
  }

  evaluateWithReason(
    tool: Tool,
    input: unknown,
    workspaceDir?: string,
  ): { decision: PolicyDecision; reason?: string } {
    const inputObj = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const commandStr = typeof inputObj.command === 'string' ? inputObj.command : undefined;
    const pathStr = typeof inputObj.path === 'string' ? inputObj.path : undefined;
    const ruleTarget = commandStr ?? pathStr ?? tool.name;

    const matchedRule = this.matchCustomRules(tool.name, ruleTarget);
    if (matchedRule) {
      return { decision: matchedRule.decision, reason: matchedRule.reason };
    }

    if (tool.name === 'git_push') {
      return { decision: 'deny', reason: 'git_push is denied by default policy.' };
    }

    if (tool.name === 'git_commit') {
      return { decision: 'ask', reason: 'git_commit requires approval.' };
    }

    if (tool.name === 'execute_command' && commandStr !== undefined) {
      const decision = this.evaluateCommand(commandStr, workspaceDir);
      return { decision };
    }

    if (tool.policy.riskLevel === 'critical') {
      return { decision: 'block', reason: 'Critical risk tool blocked by policy.' };
    }
    if (tool.policy.riskLevel === 'high' || tool.policy.requiresApproval) {
      return { decision: 'ask' };
    }

    return { decision: 'allow' };
  }

  evaluate(tool: Tool, input: unknown, workspaceDir?: string): PolicyDecision {
    return this.evaluateWithReason(tool, input, workspaceDir).decision;
  }

  evaluateCommand(command: string, workspaceDir?: string): PolicyDecision {
    const trimmed = command.trim();
    if (!trimmed) return 'ask';

    const customRule = this.matchCustomRules('execute_command', trimmed);
    if (customRule) {
      return customRule.decision;
    }

    const parsed = splitCommandSegments(trimmed);
    if (parsed.segments.length === 0) return 'ask';

    for (const seg of parsed.segments) {
      if (matchCriticalCommand(seg)) {
        return 'block';
      }
    }

    for (const seg of parsed.segments) {
      if (segmentReferencesSensitiveFile(seg)) {
        return 'deny';
      }
    }

    for (const target of parsed.redirectionTargets) {
      if (isSensitiveFile(target) || isOutsideWorkspacePathArg(target, workspaceDir)) {
        return 'deny';
      }
    }

    if (parsed.unclosedQuote || parsed.hasSubshell || parsed.hasWrapper || parsed.hasRedirection) {
      return 'ask';
    }

    let overall: PolicyDecision = 'allow';
    for (const seg of parsed.segments) {
      const segDecision = isReadOnlySegmentAllowed(seg, workspaceDir);
      if (segDecision === 'block') return 'block';
      if (segDecision === 'deny') return 'deny';
      if (segDecision === 'ask') overall = 'ask';
    }

    return overall;
  }
}
