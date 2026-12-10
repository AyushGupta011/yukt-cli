import { Tool, ToolContext, PermissionAction, ToolSafetyGuard } from './types.js';
import { PolicyDecision, PolicyEngine } from './policy-engine.js';
import { ToolResult } from '@yukt/shared';

export class ToolGateway {
  private tools: Map<string, Tool> = new Map();
  private policyEngine: PolicyEngine;
  private safety?: ToolSafetyGuard;

  constructor(policyEngine: PolicyEngine, safety?: ToolSafetyGuard) {
    this.policyEngine = policyEngine;
    this.safety = safety;
  }

  register(tool: Tool): void {
    if (this.tools.has(tool.name)) {
      throw new Error(`Tool ${tool.name} is already registered.`);
    }
    this.tools.set(tool.name, tool);
  }

  unregister(name: string): void {
    this.tools.delete(name);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  list(): Tool[] {
    return Array.from(this.tools.values());
  }

  private sanitizeResult(result: ToolResult): ToolResult {
    if (!this.safety) return result;
    return {
      ...result,
      output: result.output ? this.safety.validateOutput(result.output) : result.output,
      error: result.error ? this.safety.validateOutput(result.error) : result.error,
    };
  }

  async execute(toolName: string, input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    const tool = this.tools.get(toolName);
    if (!tool) {
      return { success: false, output: '', error: `Tool ${toolName} not found.`, durationMs: Date.now() - startTime };
    }

    try {
      const parsedInput = tool.inputSchema.parse(input);
      const inputObj = (parsedInput && typeof parsedInput === 'object'
        ? parsedInput
        : {}) as Record<string, unknown>;

      // 1. PolicyEngine evaluation (including custom rules, git_push/git_commit, command policy)
      const evaluated = this.policyEngine.evaluateWithReason(tool, parsedInput, context.workspaceDir);
      let decision: PolicyDecision = evaluated.decision;
      if (decision === 'block' || decision === 'deny') {
        const msg = evaluated.reason
          ? `Execution blocked by policy engine (${decision}): ${evaluated.reason}`
          : `Execution blocked by policy engine: ${decision}`;
        return { success: false, output: '', error: msg, durationMs: Date.now() - startTime };
      }

      // 2. SafetyLayer validation (WorkspaceGuard + CommandClassifier)
      if (this.safety) {
        if (typeof inputObj.path === 'string') {
          const pathCheck = this.safety.validatePath(inputObj.path, context.workspaceDir);
          if (!pathCheck.allowed || pathCheck.action === 'block' || pathCheck.action === 'deny') {
            return {
              success: false,
              output: '',
              error: pathCheck.reason || 'Path blocked by safety policy.',
              durationMs: Date.now() - startTime,
            };
          }
        }
        if (typeof inputObj.cwd === 'string') {
          const cwdCheck = this.safety.validatePath(inputObj.cwd, context.workspaceDir);
          if (!cwdCheck.allowed || cwdCheck.action === 'block' || cwdCheck.action === 'deny') {
            return {
              success: false,
              output: '',
              error: cwdCheck.reason || 'Working directory blocked by safety policy.',
              durationMs: Date.now() - startTime,
            };
          }
        }
        if (tool.name === 'execute_command' && typeof inputObj.command === 'string') {
          const cmdCheck = this.safety.validateCommand(inputObj.command, context.workspaceDir);
          if (!cmdCheck.allowed || cmdCheck.action === 'block' || cmdCheck.action === 'deny') {
            return {
              success: false,
              output: '',
              error: cmdCheck.reason || 'Command blocked by safety policy.',
              durationMs: Date.now() - startTime,
            };
          }
          if (cmdCheck.action === 'ask') {
            decision = 'ask';
          }
        }
      }

      // 3. User / mode permission check
      let permissionAction: PermissionAction = 'allow';
      if (decision === 'ask') {
        permissionAction = await context.permissions.check(tool, parsedInput);
        if (permissionAction === 'deny' || permissionAction === 'block') {
          return { success: false, output: '', error: 'Execution denied by user.', durationMs: Date.now() - startTime };
        }
      }

      const rawResult = await tool.execute(parsedInput, context);
      return this.sanitizeResult(rawResult);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown error occurred.';
      const safeMessage = this.safety ? this.safety.validateOutput(message) : message;
      context.logger.error({ toolName, error: safeMessage }, 'Tool execution failed');
      return this.sanitizeResult({
        success: false,
        output: '',
        error: safeMessage,
        durationMs: Date.now() - startTime,
      });
    }
  }
}
