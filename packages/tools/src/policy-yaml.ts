import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

export const PolicyRuleYamlSchema = z.object({
  tool: z.string().min(1, 'Rule "tool" must be a non-empty string'),
  action: z.enum(['allow', 'ask', 'deny'], {
    errorMap: () => ({ message: 'Rule "action" must be one of: allow, ask, deny' }),
  }),
  command: z.string().optional(),
  path: z.string().optional(),
  argument: z.string().optional(),
  pattern: z.string().optional(),
  reason: z.string().optional(),
});

export const PolicyFileSchema = z.object({
  version: z.number().int().positive().optional(),
  rules: z.array(PolicyRuleYamlSchema).default([]),
});

export type PolicyRuleYaml = z.infer<typeof PolicyRuleYamlSchema>;
export type PolicyFileConfig = z.infer<typeof PolicyFileSchema>;

export interface LoadedPolicyRule extends PolicyRuleYaml {
  source: 'project' | 'user' | 'programmatic';
  filePath?: string;
  ruleIndex: number;
}

export function getProjectPolicyPath(workspaceDir: string): string {
  return path.join(workspaceDir, '.yukt', 'policy.yaml');
}

export function getUserPolicyPath(configDir?: string): string {
  const baseDir = configDir || process.env.YUKT_CONFIG_DIR || path.join(os.homedir(), '.yukt');
  return path.join(baseDir, 'policy.yaml');
}

export function parsePolicyYaml(rawYaml: string, sourceLabel: string): PolicyFileConfig {
  let parsed: unknown;
  try {
    parsed = parseYaml(rawYaml);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid YAML syntax in policy file ${sourceLabel}: ${msg}`);
  }

  if (parsed === null || parsed === undefined) {
    return { rules: [] };
  }

  const result = PolicyFileSchema.safeParse(parsed);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid policy schema in ${sourceLabel}: ${details}`);
  }

  return result.data;
}

export function loadPolicyFile(
  filePath: string,
  source: 'project' | 'user',
): LoadedPolicyRule[] {
  if (!fs.existsSync(filePath)) {
    return [];
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const validated = parsePolicyYaml(raw, filePath);
  return validated.rules.map((rule, idx) => ({
    ...rule,
    source,
    filePath,
    ruleIndex: idx + 1,
  }));
}

export function loadMergedPolicyRules(options: {
  workspaceDir?: string;
  configDir?: string;
  userPolicyPath?: string;
}): {
  rules: LoadedPolicyRule[];
  loadedFiles: string[];
} {
  const loadedFiles: string[] = [];
  const rules: LoadedPolicyRule[] = [];

  if (options.workspaceDir) {
    const projectPath = getProjectPolicyPath(options.workspaceDir);
    if (fs.existsSync(projectPath)) {
      loadedFiles.push(projectPath);
      rules.push(...loadPolicyFile(projectPath, 'project'));
    }
  }

  const userPath = options.userPolicyPath ?? getUserPolicyPath(options.configDir);
  if (fs.existsSync(userPath)) {
    loadedFiles.push(userPath);
    rules.push(...loadPolicyFile(userPath, 'user'));
  }

  return { rules, loadedFiles };
}

function globToRegExp(glob: string, caseInsensitive = false): RegExp {
  let regexStr = '^';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    const next = glob[i + 1];
    if (ch === '*' && next === '*') {
      regexStr += '.*';
      i++;
      continue;
    }
    if (ch === '*') {
      regexStr += '.*';
      continue;
    }
    if (ch === '?') {
      regexStr += '.';
      continue;
    }
    regexStr += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  regexStr += '$';
  return new RegExp(regexStr, caseInsensitive ? 'i' : '');
}

export function matchesPolicyPattern(
  pattern: string,
  target: string,
  options?: { isPath?: boolean },
): boolean {
  const normalizedTarget = options?.isPath ? target.replace(/\\/g, '/') : target;
  const regexMatch = /^\/(.+)\/([gimsuy]*)$/.exec(pattern);
  if (regexMatch && regexMatch[1]) {
    const re = new RegExp(regexMatch[1], regexMatch[2] || (options?.isPath && process.platform === 'win32' ? 'i' : ''));
    return re.test(normalizedTarget);
  }

  const normalizedPattern = options?.isPath ? pattern.replace(/\\/g, '/') : pattern;
  if (normalizedPattern.includes('*') || normalizedPattern.includes('?')) {
    const re = globToRegExp(
      normalizedPattern,
      Boolean(options?.isPath && process.platform === 'win32'),
    );
    return re.test(normalizedTarget);
  }

  if (options?.isPath && process.platform === 'win32') {
    return normalizedTarget.toLowerCase().includes(normalizedPattern.toLowerCase());
  }
  return normalizedTarget.includes(normalizedPattern);
}

export function matchesToolSelector(ruleTool: string, toolName: string): boolean {
  if (ruleTool === '*') return true;
  if (ruleTool.includes('*') || ruleTool.includes('?')) {
    return globToRegExp(ruleTool).test(toolName);
  }
  return ruleTool === toolName;
}
