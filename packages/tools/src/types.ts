import { ZodSchema } from 'zod';
import { ToolResult, ToolPolicy, YuktLogger } from '@yukt/shared';

export interface ToolContext {
  workspaceDir: string;
  sessionId: string;
  signal?: AbortSignal;
  permissions: PermissionManager;
  logger: YuktLogger;
  onPolicyDecision?: (info: {
    toolName: string;
    decision: 'allow' | 'ask' | 'deny' | 'block';
    reason?: string;
  }) => void;
}

export interface Tool {
  name: string;
  description: string;
  inputSchema: ZodSchema;
  policy: ToolPolicy;
  execute(input: unknown, context: ToolContext): Promise<ToolResult>;
}

export interface PermissionManager {
  check(tool: Tool, input: unknown): Promise<PermissionAction>;
  requestPermission(tool: Tool, input: unknown, description: string): Promise<PermissionAction>;
  grantForSession(toolName: string): void;
  isGrantedForSession(toolName: string): boolean;
}

export type PermissionAction = 'allow' | 'allow_session' | 'deny' | 'block';

export interface SafetyCheckResult {
  allowed: boolean;
  action: 'allow' | 'ask' | 'deny' | 'block';
  reason?: string;
}

export interface ToolSafetyGuard {
  validateCommand(command: string, workspace: string): SafetyCheckResult;
  validatePath(filePath: string, workspace: string): SafetyCheckResult;
  validateOutput(output: string): string;
}
