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
  hasRedirection: boolean;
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
    if (ch === '\\' && quote !== "'") {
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

/**
 * Splits a shell command string into individual command segments across `;`, `&&`, `||`, `|`, `&`,
 * newlines, and extracts nested subshell expressions (`$(...)` and backticks).
 */
export function splitCommandSegments(command: string): ParsedCommand {
  const segments: string[] = [];
  const nestedCommands: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  let escape = false;
  let hasSubshell = false;
  let hasRedirection = false;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    const next = command[i + 1];

    if (escape) {
      current += ch;
      escape = false;
      continue;
    }

    if (ch === '\\' && quote !== "'") {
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
        return { segments: [command.trim()].filter(Boolean), hasSubshell: true, hasRedirection, unclosedQuote: true };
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
        return { segments: [command.trim()].filter(Boolean), hasSubshell: true, hasRedirection, unclosedQuote: true };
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

    // Process substitution <( ) / >( )
    if ((ch === '<' || ch === '>') && next === '(') {
      hasSubshell = true;
    }

    // Output redirection > or >>
    if (ch === '>') {
      hasRedirection = true;
    }

    // Command separators: ;, &&, ||, |, &, \n, \r
    if (ch === ';' || ch === '\n' || ch === '\r') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (current.trim()) segments.push(current.trim());
      current = '';
      i++;
      continue;
    }
    if (ch === '|' || ch === '&') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }

    current += ch;
  }

  if (current.trim()) {
    segments.push(current.trim());
  }

  for (const nested of nestedCommands) {
    const parsedNested = splitCommandSegments(nested);
    segments.push(...parsedNested.segments);
    if (parsedNested.hasRedirection) hasRedirection = true;
    if (parsedNested.unclosedQuote) {
      return { segments, hasSubshell, hasRedirection, unclosedQuote: true };
    }
  }

  return {
    segments,
    hasSubshell,
    hasRedirection,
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

function isReadOnlySegmentAllowed(segment: string, workspaceDir?: string): PolicyDecision {
  const tokens = tokenizeSegment(segment);
  if (tokens.length === 0) return 'ask';

  const cmd = tokens[0]!.toLowerCase();
  const args = tokens.slice(1);

  // Check if any file-like argument targets a sensitive file
  for (const arg of args) {
    if (!arg.startsWith('-') && isSensitiveFile(arg)) {
      return 'deny';
    }
  }

  if (cmd === 'pwd') {
    return args.every((a) => a.startsWith('-')) ? 'allow' : 'ask';
  }

  if (cmd === 'ls' || cmd === 'dir') {
    for (const arg of args) {
      if (arg.startsWith('-')) continue;
      if (workspaceDir && !isPathWithinWorkspace(arg, workspaceDir)) {
        return 'ask';
      }
      if (!workspaceDir && (arg.startsWith('/') || arg.startsWith('~') || arg.includes('..') || /^[a-zA-Z]:/.test(arg))) {
        return 'ask';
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
      for (const a of rest) {
        if (a.startsWith('-')) continue;
        if (workspaceDir && a.includes('..') && !isPathWithinWorkspace(a, workspaceDir)) {
          return 'ask';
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
      if (isSensitiveFile(fileArg)) return 'deny';
      if (workspaceDir) {
        if (!isPathWithinWorkspace(fileArg, workspaceDir)) return 'ask';
      } else if (
        fileArg.startsWith('/') ||
        fileArg.startsWith('~') ||
        fileArg.includes('..') ||
        /^[a-zA-Z]:/.test(fileArg)
      ) {
        return 'ask';
      }
    }
    return 'allow';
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

    if (parsed.unclosedQuote || parsed.hasSubshell || parsed.hasRedirection) {
      // Check if any segment accesses sensitive files even inside subshells
      for (const seg of parsed.segments) {
        const tokens = tokenizeSegment(seg);
        if (tokens.some((t) => !t.startsWith('-') && isSensitiveFile(t))) {
          return 'deny';
        }
      }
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
