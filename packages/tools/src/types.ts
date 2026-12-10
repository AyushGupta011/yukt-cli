import { ZodSchema } from 'zod';
import { TodoItem, ToolResult, ToolPolicy, YuktLogger } from '@yukt/shared';

export interface ToolContext {
  workspaceDir: string;
  sessionId: string;
  signal?: AbortSignal;
  permissions: PermissionManager;
  logger: YuktLogger;
  sandbox?: boolean;
  sandboxImage?: string;
  todos?: TodoItem[];
  injectionTainted?: boolean;
  onTodoUpdate?: (todos: TodoItem[]) => void;
  onInjectionDetected?: (info: { toolName: string; source: string; patterns: string[] }) => void;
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
  jsonSchemaOverride?: Record<string, unknown>;
  policy: ToolPolicy;
  execute(input: unknown, context: ToolContext): Promise<ToolResult>;
}

export interface PermissionCheckOptions {
  workspaceDir?: string;
  forceAsk?: boolean;
  taintReason?: string;
}

export interface PermissionManager {
  check(tool: Tool, input: unknown, options?: PermissionCheckOptions): Promise<PermissionAction>;
  requestPermission(tool: Tool, input: unknown, description: string): Promise<PermissionAction>;
  grantForSession(toolName: string): void;
  isGrantedForSession(toolName: string): boolean;
  setInjectionTainted?(tainted: boolean): void;
  isInjectionTainted?(): boolean;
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
  inspectUntrustedContent?(
    text: string,
    source: 'repository' | 'tool_output' | 'mcp' | 'web' | 'command_output',
  ): { suspicious: boolean; confidence: number; patterns: string[] };
}
