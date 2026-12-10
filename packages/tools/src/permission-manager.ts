import { ExecutionMode } from '@yukt/shared';
import { PermissionManager, PermissionAction, Tool } from './types.js';

const EDIT_MODE_AUTO_TOOLS = new Set(['edit_file', 'write_file']);

/**
 * Permission manager that stores per-session grants, enforces execution mode
 * (`ask` vs `edit`), and invokes an async callback to ask the user.
 */
export class DefaultPermissionManager implements PermissionManager {
  private sessionGrants: Set<string> = new Set();
  private permissionsDefault: 'ask' | 'allow' | 'deny';
  private mode: ExecutionMode;

  constructor(
    private onAskUser: (tool: Tool, input: unknown, description: string) => Promise<PermissionAction>,
    permissionsDefault: 'ask' | 'allow' | 'deny' = 'ask',
    mode: ExecutionMode = 'ask',
  ) {
    this.permissionsDefault = permissionsDefault;
    this.mode = mode;
  }

  async check(tool: Tool, input: unknown): Promise<PermissionAction> {
    if (this.permissionsDefault === 'deny') {
      return 'deny';
    }

    if (this.mode === 'auto' || this.permissionsDefault === 'allow') {
      return 'allow';
    }

    // In 'edit' mode, file edits/writes are auto-approved; commands and git_commit still ask.
    if (this.mode === 'edit' && EDIT_MODE_AUTO_TOOLS.has(tool.name)) {
      return 'allow';
    }

    // If already granted for session, allow
    if (this.sessionGrants.has(tool.name)) {
      return 'allow_session';
    }

    // Ask user
    const inputStr = JSON.stringify(input, null, 2);
    const truncated = inputStr.length > 500 ? inputStr.slice(0, 500) + '...' : inputStr;
    const description = `${tool.name}(${truncated})`;

    return this.requestPermission(tool, input, description);
  }

  async requestPermission(tool: Tool, input: unknown, description: string): Promise<PermissionAction> {
    const action = await this.onAskUser(tool, input, description);
    if (action === 'allow_session') {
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
 * Auto-allow permission manager for explicit `--mode auto` mode.
 * Never asks the user for permission — always allows tools that pass PolicyEngine.
 */
export class AutoPermissionManager implements PermissionManager {
  async check(_tool: Tool, _input: unknown): Promise<PermissionAction> {
    return 'allow';
  }

  async requestPermission(_tool: Tool, _input: unknown, _description: string): Promise<PermissionAction> {
    return 'allow';
  }

  grantForSession(_toolName: string): void {}

  isGrantedForSession(_toolName: string): boolean {
    return true;
  }
}
