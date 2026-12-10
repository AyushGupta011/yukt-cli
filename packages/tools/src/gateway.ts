import { Tool, ToolContext, PermissionAction } from './types.js';
import { PolicyEngine } from './policy-engine.js';
import { ToolResult } from '@yukt/shared';

export class ToolGateway {
  private tools: Map<string, Tool> = new Map();
  private policyEngine: PolicyEngine;
  
  constructor(policyEngine: PolicyEngine) {
    this.policyEngine = policyEngine;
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
  
  async execute(toolName: string, input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    const tool = this.tools.get(toolName);
    if (!tool) {
      return { success: false, output: '', error: `Tool ${toolName} not found.`, durationMs: Date.now() - startTime };
    }

    try {
      const parsedInput = tool.inputSchema.parse(input);

      const decision = this.policyEngine.evaluate(tool, parsedInput);
      if (decision === 'block' || decision === 'deny') {
         return { success: false, output: '', error: `Execution blocked by policy engine: ${decision}`, durationMs: Date.now() - startTime };
      }

      let permissionAction: PermissionAction = 'allow';
      if (decision === 'ask' || tool.policy.requiresApproval) {
        permissionAction = await context.permissions.check(tool, parsedInput);
        if (permissionAction === 'deny' || permissionAction === 'block') {
           return { success: false, output: '', error: `Execution denied by user.`, durationMs: Date.now() - startTime };
        }
      }

      return await tool.execute(parsedInput, context);
    } catch (err: any) {
      context.logger.error({ err, toolName }, 'Tool execution failed');
      return { success: false, output: '', error: err.message || 'Unknown error occurred.', durationMs: Date.now() - startTime };
    }
  }
}
