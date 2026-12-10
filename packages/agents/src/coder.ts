import { Agent, AgentContext, AgentRuntime, SYSTEM_PROMPTS } from '@yukt/core';
import { AgentResult } from '@yukt/shared';

export class CoderAgent implements Agent {
  id = 'coder';
  name = 'Coder';
  description = 'Implements changes according to plan';

  constructor(private runtime: AgentRuntime) {}

  async execute(context: AgentContext): Promise<AgentResult> {
    context.contextBuilder.addSystemPrompt(SYSTEM_PROMPTS.coder);
    
    if (context.taskState.plan) {
      context.contextBuilder.addUserMessage(`Implementation Plan:\n${context.taskState.plan}`);
    }

    return await this.runtime.runAgent(this, context);
  }
}
