import { Tool, ToolContext, PermissionAction, ToolSafetyGuard } from './types.js';
import { PolicyDecision, PolicyEngine } from './policy-engine.js';
import { ToolResult } from '@yukt/shared';

function truncateUtf8ToMaxBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || !text) return text;
  const totalBytes = Buffer.byteLength(text, 'utf8');
  if (totalBytes <= maxBytes) return text;

  // Iteratively fit prefix + "\n[truncated N bytes]" within maxBytes
  let keptBytes = 0;
  const fullPrefix = sliceUtf8ByBytes(text, maxBytes);
  keptBytes = Buffer.byteLength(fullPrefix, 'utf8');
  let omittedBytes = Math.max(0, totalBytes - keptBytes);
  let marker = `\n[truncated ${omittedBytes} bytes]`;
  const markerBytes = Buffer.byteLength(marker, 'utf8');

  if (markerBytes >= maxBytes) {
    const compactMarker = `[truncated ${totalBytes} bytes]`;
    return compactMarker;
  }

  const budgetForPrefix = maxBytes - markerBytes;
  const prefix = sliceUtf8ByBytes(text, budgetForPrefix);
  const actualPrefixBytes = Buffer.byteLength(prefix, 'utf8');
  omittedBytes = Math.max(0, totalBytes - actualPrefixBytes);
  marker = `\n[truncated ${omittedBytes} bytes]`;

  if (actualPrefixBytes + Buffer.byteLength(marker, 'utf8') > maxBytes) {
    const tighterPrefix = sliceUtf8ByBytes(
      text,
      Math.max(0, maxBytes - Buffer.byteLength(marker, 'utf8')),
    );
    const finalOmitted = Math.max(0, totalBytes - Buffer.byteLength(tighterPrefix, 'utf8'));
    return `${tighterPrefix}\n[truncated ${finalOmitted} bytes]`;
  }

  return `${prefix}${marker}`;
}

function sliceUtf8ByBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  let byteCount = 0;
  let endIndex = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (byteCount + chBytes > maxBytes) break;
    byteCount += chBytes;
    endIndex += ch.length;
  }
  return text.slice(0, endIndex);
}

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

  private finalizeResult(result: ToolResult, maxOutputBytes?: number): ToolResult {
    let output = result.output;
    let error = result.error;

    if (this.safety) {
      output = output ? this.safety.validateOutput(output) : output;
      error = error ? this.safety.validateOutput(error) : error;
    }

    if (maxOutputBytes && maxOutputBytes > 0 && output) {
      output = truncateUtf8ToMaxBytes(output, maxOutputBytes);
    }

    return {
      ...result,
      output,
      error,
    };
  }

  async execute(toolName: string, input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    const tool = this.tools.get(toolName);
    if (!tool) {
      return {
        success: false,
        output: '',
        error: `Tool ${toolName} not found.`,
        durationMs: Date.now() - startTime,
      };
    }

    try {
      const parsedInput = tool.inputSchema.parse(input);
      const inputObj = (parsedInput && typeof parsedInput === 'object'
        ? parsedInput
        : {}) as Record<string, unknown>;

      // 1. PolicyEngine evaluation (including custom rules, git_push/git_commit, command policy)
      const evaluated = this.policyEngine.evaluateWithReason(tool, parsedInput, context.workspaceDir);
      let decision: PolicyDecision = evaluated.decision;
      let decisionReason: string | undefined = evaluated.reason;
      if (decision === 'block' || decision === 'deny') {
        context.onPolicyDecision?.({ toolName: tool.name, decision, reason: decisionReason });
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
            context.onPolicyDecision?.({
              toolName: tool.name,
              decision: pathCheck.action,
              reason: pathCheck.reason,
            });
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
            context.onPolicyDecision?.({
              toolName: tool.name,
              decision: cwdCheck.action,
              reason: cwdCheck.reason,
            });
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
            context.onPolicyDecision?.({
              toolName: tool.name,
              decision: cmdCheck.action,
              reason: cmdCheck.reason,
            });
            return {
              success: false,
              output: '',
              error: cmdCheck.reason || 'Command blocked by safety policy.',
              durationMs: Date.now() - startTime,
            };
          }
          if (cmdCheck.action === 'ask') {
            decision = 'ask';
            decisionReason = cmdCheck.reason || decisionReason;
          }
        }
      }

      context.onPolicyDecision?.({ toolName: tool.name, decision, reason: decisionReason });

      // 3. User / mode permission check
      let permissionAction: PermissionAction = 'allow';
      if (decision === 'ask') {
        permissionAction = await context.permissions.check(tool, parsedInput);
        if (permissionAction === 'deny' || permissionAction === 'block') {
          context.onPolicyDecision?.({
            toolName: tool.name,
            decision: permissionAction,
            reason: 'User denied permission',
          });
          return {
            success: false,
            output: '',
            error: 'Execution denied by user.',
            durationMs: Date.now() - startTime,
          };
        }
      }

      const rawResult = await tool.execute(parsedInput, context);
      return this.finalizeResult(rawResult, tool.policy.maxOutputBytes);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown error occurred.';
      const safeMessage = this.safety ? this.safety.validateOutput(message) : message;
      context.logger.error({ toolName, error: safeMessage }, 'Tool execution failed');
      return this.finalizeResult(
        {
          success: false,
          output: '',
          error: safeMessage,
          durationMs: Date.now() - startTime,
        },
        tool.policy.maxOutputBytes,
      );
    }
  }
}
