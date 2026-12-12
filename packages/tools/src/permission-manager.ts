import * as fs from 'fs';
import { ExecutionMode } from '@yukt/shared';
import { createUnifiedDiff } from './filesystem/diff-utils.js';
import { resolveSafePath } from './filesystem/path-security.js';
import { getCodeExecutionRiskTargetsForInput } from './policy-engine.js';
import { PermissionAction, PermissionCheckOptions, PermissionManager, Tool } from './types.js';

const EDIT_MODE_AUTO_TOOLS = new Set(['edit_file', 'write_file', 'create_file']);

export function isPrivilegedTool(tool: Tool): boolean {
  return (
    tool.policy.requiresApproval ||
    tool.policy.destructive ||
    tool.policy.riskLevel === 'high' ||
    tool.policy.riskLevel === 'critical' ||
    EDIT_MODE_AUTO_TOOLS.has(tool.name) ||
    tool.name === 'execute_command' ||
    tool.name === 'web_fetch' ||
    tool.name.startsWith('mcp__')
  );
}

export function formatApprovalPreview(
  tool: Tool,
  input: unknown,
  workspaceDir?: string,
): string {
  const obj = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const riskTargets = getCodeExecutionRiskTargetsForInput(tool.name, input);
  const riskPrefix =
    riskTargets.length > 0
      ? `[SECURITY WARNING: Modifying ${riskTargets.join(', ')} can execute code later]\n`
      : '';

  if (tool.name === 'execute_command' && typeof obj.command === 'string') {
    const cwdSuffix =
      typeof obj.cwd === 'string' && obj.cwd !== '.' ? ` (cwd: ${obj.cwd})` : '';
    return `${riskPrefix}$ ${obj.command}${cwdSuffix}`;
  }

  if (tool.name === 'web_fetch' && typeof obj.url === 'string') {
    return `${riskPrefix}GET ${obj.url}`;
  }

  if (
    (tool.name === 'write_file' || tool.name === 'create_file') &&
    typeof obj.path === 'string' &&
    typeof obj.content === 'string'
  ) {
    let previous = '';
    let isNew = true;
    if (workspaceDir) {
      try {
        const safePath = resolveSafePath(obj.path, workspaceDir);
        if (fs.existsSync(safePath)) {
          previous = fs.readFileSync(safePath, 'utf8');
          isNew = false;
        }
      } catch {
        // Ignore read error; still show diff preview of new content
      }
    }
    const diff = createUnifiedDiff(obj.path, previous, obj.content, isNew);
    const clipped = diff.length > 2500 ? `${diff.slice(0, 2500)}\n... [diff truncated]` : diff;
    return `${riskPrefix}${clipped}`;
  }

  if (tool.name === 'edit_file' && typeof obj.path === 'string' && Array.isArray(obj.edits)) {
    const edits = obj.edits as Array<{ oldText?: unknown; newText?: unknown }>;
    if (workspaceDir) {
      try {
        const safePath = resolveSafePath(obj.path, workspaceDir);
        const original = fs.readFileSync(safePath, 'utf8');
        let next = original;
        for (const edit of edits) {
          if (typeof edit.oldText === 'string' && typeof edit.newText === 'string') {
            next = next.split(edit.oldText).join(edit.newText);
          }
        }
        const diff = createUnifiedDiff(obj.path, original, next, false);
        const clipped = diff.length > 2500 ? `${diff.slice(0, 2500)}\n... [diff truncated]` : diff;
        return `${riskPrefix}${clipped}`;
      } catch {
        // Fallback to raw patch hunks
      }
    }
    const hunks = edits.map((e, i) => {
      const oldLines = String(e.oldText ?? '').split(/\r?\n/).map((l) => `- ${l}`).join('\n');
      const newLines = String(e.newText ?? '').split(/\r?\n/).map((l) => `+ ${l}`).join('\n');
      return `@@ hunk ${i + 1} (${obj.path}) @@\n${oldLines}\n${newLines}`;
    });
    return `${riskPrefix}${hunks.join('\n')}`;
  }

  const inputStr = JSON.stringify(input, null, 2);
  const truncated = inputStr.length > 1500 ? `${inputStr.slice(0, 1500)}...` : inputStr;
  return `${riskPrefix}${tool.name}\n${truncated}`;
}

/**
 * Permission manager that stores per-session grants, enforces execution mode
 * (`ask` vs `edit`), and disables auto-approval once prompt-injection taint is set.
 */
export class DefaultPermissionManager implements PermissionManager {
  private sessionGrants: Set<string> = new Set();
  private permissionsDefault: 'ask' | 'allow' | 'deny';
  private mode: ExecutionMode;
  private injectionTainted = false;

  constructor(
    private onAskUser: (tool: Tool, input: unknown, description: string) => Promise<PermissionAction>,
    permissionsDefault: 'ask' | 'allow' | 'deny' = 'ask',
    mode: ExecutionMode = 'ask',
  ) {
    this.permissionsDefault = permissionsDefault;
    this.mode = mode;
  }

  setInjectionTainted(tainted: boolean): void {
    this.injectionTainted = tainted;
  }

  isInjectionTainted(): boolean {
    return this.injectionTainted;
  }

  async check(
    tool: Tool,
    input: unknown,
    options?: PermissionCheckOptions,
  ): Promise<PermissionAction> {
    if (this.permissionsDefault === 'deny') {
      return 'deny';
    }

    const riskTargets = getCodeExecutionRiskTargetsForInput(tool.name, input);
    const hasCodeExecutionRisk = riskTargets.length > 0;
    const taintedBlockAuto = this.injectionTainted && isPrivilegedTool(tool);
    const bypassAuto = Boolean(options?.forceAsk) || taintedBlockAuto || hasCodeExecutionRisk;

    if (!bypassAuto) {
      if (this.mode === 'auto' || this.permissionsDefault === 'allow') {
        return 'allow';
      }

      if (this.mode === 'edit' && EDIT_MODE_AUTO_TOOLS.has(tool.name)) {
        return 'allow';
      }

      if (this.sessionGrants.has(tool.name)) {
        return 'allow_session';
      }
    }

    const preview = formatApprovalPreview(tool, input, options?.workspaceDir);
    const taintBanner = taintedBlockAuto
      ? `[SECURITY WARNING: Prompt injection flagged earlier — auto-approval disabled]\n`
      : '';
    const description = `${taintBanner}${preview}`;

    return this.requestPermission(tool, input, description);
  }

  async requestPermission(tool: Tool, input: unknown, description: string): Promise<PermissionAction> {
    const action = await this.onAskUser(tool, input, description);
    const hasRiskTarget = getCodeExecutionRiskTargetsForInput(tool.name, input).length > 0;
    if (action === 'allow_session' && !this.injectionTainted && !hasRiskTarget) {
      this.sessionGrants.add(tool.name);
    }
    return action;
  }

  grantForSession(toolName: string): void {
    this.sessionGrants.add(toolName);
  }

  isGrantedForSession(toolName: string): boolean {
    return this.sessionGrants.has(toolName);
  }
}

/**
 * Auto-allow permission manager for explicit `--mode auto` / `--yes` mode.
 * Fails closed (`deny`) on privileged tools once prompt-injection taint is active.
 */
export class AutoPermissionManager implements PermissionManager {
  private injectionTainted = false;

  setInjectionTainted(tainted: boolean): void {
    this.injectionTainted = tainted;
  }

  isInjectionTainted(): boolean {
    return this.injectionTainted;
  }

  async check(tool: Tool, _input: unknown): Promise<PermissionAction> {
    if (this.injectionTainted && isPrivilegedTool(tool)) {
      return 'deny';
    }
    return 'allow';
  }

  async requestPermission(tool: Tool, _input: unknown, _description: string): Promise<PermissionAction> {
    if (this.injectionTainted && isPrivilegedTool(tool)) {
      return 'deny';
    }
    return 'allow';
  }

  grantForSession(_toolName: string): void {}

  isGrantedForSession(_toolName: string): boolean {
    return !this.injectionTainted;
  }
}
