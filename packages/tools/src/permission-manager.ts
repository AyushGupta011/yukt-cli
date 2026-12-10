import { PermissionManager, PermissionAction, Tool } from './types.js';

/**
 * Permission manager that stores per-session grants and fires an async callback
 * to ask the user (via TUI) for any tools that require approval.
 */
export class DefaultPermissionManager implements PermissionManager {
  private sessionGrants: Set<string> = new Set();
  private permissionsDefault: 'ask' | 'allow' | 'deny';

  constructor(
    private onAskUser: (tool: Tool, input: unknown, description: string) => Promise<PermissionAction>,
    permissionsDefault: 'ask' | 'allow' | 'deny' = 'ask'
  ) {
    this.permissionsDefault = permissionsDefault;
  }

  async check(tool: Tool, input: unknown): Promise<PermissionAction> {
    // If already granted for session, always allow
    if (this.sessionGrants.has(tool.name)) {
      return 'allow_session';
    }

    if (!tool.policy.requiresApproval) {
      return 'allow';
    }

    if (this.permissionsDefault === 'allow') {
      return 'allow';
    }

    if (this.permissionsDefault === 'deny') {
      return 'deny';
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
 * Auto-allow permission manager for non-interactive / auto mode.
 * Never asks the user for permission — always allows.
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
