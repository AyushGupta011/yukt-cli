import { Tool } from './types.js';
import { isPathWithinWorkspace, isSensitiveFile } from './filesystem/path-security.js';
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
    if (sub === 'push' || args.some((a, i) => !a.startsWith('-') && a.toLowerCase() === 'push' && (i === 0 || !args[i - 1]?.startsWith('-')))) {
      return 'deny';
    }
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

const DECISION_RANK: Record<PolicyDecision, number> = {
  allow: 0,
  ask: 1,
  deny: 2,
  block: 3,
};

function decisionRank(decision: PolicyDecision): number {
  return DECISION_RANK[decision];
}

export class PolicyEngine {
  private rules: PolicyRule[] = [];
  private loadedFiles: string[] = [];

  static fromWorkspace(options: {
    workspaceDir?: string;
    configDir?: string;
    userPolicyPath?: string;
  }): PolicyEngine {
    const engine = new PolicyEngine();
    engine.loadPolicyFiles(options);
    return engine;
  }

  loadPolicyFiles(options: {
    workspaceDir?: string;
    configDir?: string;
    userPolicyPath?: string;
  }): void {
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

    // Check explicit non-project custom / user YAML rules (first match wins)
    const customRule = this.matchCustomRules('execute_command', fullFields, 'non-project');
    if (customRule) {
      const isCompound =
        parsed.segments.length > 1 ||
        parsed.hasSubshell ||
        parsed.hasWrapper ||
        parsed.hasRedirection ||
        parsed.unclosedQuote;

      if (customRule.decision !== 'allow' || !isCompound) {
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

      if (!parsed.unclosedQuote && !parsed.hasSubshell && !parsed.hasWrapper) {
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

    if (parsed.unclosedQuote || parsed.hasSubshell || parsed.hasWrapper || parsed.hasRedirection) {
      return {
        decision: 'ask',
        reason: 'Command uses shell subshells, wrappers, redirection, or unclosed quotes.',
        source: 'default',
        segments: parsed.segments,
        loadedPolicyFiles: this.loadedFiles,
      };
    }

    let overall: PolicyDecision = 'allow';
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
        overall = 'ask';
      }
    }

    return {
      decision: overall,
      reason:
        overall === 'allow'
          ? 'All command segments match the read-only allowlist or allow policy.'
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
    if (parsed.segments.length === 0) {
      return {
        decision: 'ask',
        reason: 'Command could not be segmented cleanly.',
        source: 'default',
        segments: parsed.segments,
        loadedPolicyFiles: this.loadedFiles,
      };
    }

    // Critical safety checks never bypassable by YAML allow rules
    for (const seg of parsed.segments) {
      const critReason = matchCriticalCommand(seg);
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

    for (const seg of parsed.segments) {
      if (segmentReferencesSensitiveFile(seg)) {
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
      if (isSensitiveFile(target) || isOutsideWorkspacePathArg(target, workspaceDir)) {
        return {
          decision: 'deny',
          reason: `Redirection target "${target}" is outside workspace or sensitive.`,
          source: 'safety',
          segments: parsed.segments,
          loadedPolicyFiles: this.loadedFiles,
        };
      }
    }

    const base = this.evaluateBaseCommandWithDetails(command, parsed, workspaceDir);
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
  ): PolicyEvaluationResult {
    const inputObj = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const commandStr = typeof inputObj.command === 'string' ? inputObj.command : undefined;
    const pathStr = typeof inputObj.path === 'string' ? inputObj.path : undefined;
    const urlStr = typeof inputObj.url === 'string' ? inputObj.url : undefined;
    const argumentStr =
      commandStr ?? pathStr ?? urlStr ?? (typeof input === 'string' ? input : JSON.stringify(inputObj));
    const targetStr = commandStr ?? pathStr ?? urlStr ?? argumentStr ?? toolName;

    // Sensitive file safety invariant applies even before custom rules
    if (pathStr && isSensitiveFile(pathStr)) {
      return {
        decision: 'deny',
        reason: `Path "${pathStr}" is a sensitive file protected by policy.`,
        source: 'safety',
        loadedPolicyFiles: this.loadedFiles,
      };
    }

    if (toolName === 'execute_command' && commandStr !== undefined) {
      return this.evaluateCommandWithDetails(commandStr, workspaceDir);
    }

    const fields = {
      command: commandStr,
      path: pathStr,
      argument: argumentStr,
      target: targetStr,
    };
    const matchedRule = this.matchCustomRules(toolName, fields, 'non-project');
    let base: PolicyEvaluationResult;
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

    // Project policy may ONLY tighten (allow -> ask/deny/block, ask -> deny/block)
    return this.applyProjectTightening(base, toolName, [fields]);
  }

  evaluateWithReason(
    tool: Tool,
    input: unknown,
    workspaceDir?: string,
  ): PolicyEvaluationResult {
    return this.evaluateInputWithExplanation(tool.name, input, workspaceDir, tool);
  }

  evaluate(tool: Tool, input: unknown, workspaceDir?: string): PolicyDecision {
    return this.evaluateWithReason(tool, input, workspaceDir).decision;
  }

  evaluateCommand(command: string, workspaceDir?: string): PolicyDecision {
    return this.evaluateCommandWithDetails(command, workspaceDir).decision;
  }
}
