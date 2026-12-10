import { Agent, AgentContext, AgentRuntime, SYSTEM_PROMPTS } from '@yukt/core';
import { AgentResult } from '@yukt/shared';

export class DebuggerAgent implements Agent {
  id = 'debugger';
  name = 'Debugger';
  description = 'Analyzes failures and makes fixes';

  constructor(private runtime: AgentRuntime) {}

  async execute(context: AgentContext): Promise<AgentResult> {
    context.contextBuilder.addSystemPrompt(SYSTEM_PROMPTS.debugger);
    
    return await this.runtime.runAgent(this, context);
  }
}
