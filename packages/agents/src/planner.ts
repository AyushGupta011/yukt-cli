import { Agent, AgentContext, AgentRuntime, SYSTEM_PROMPTS } from '@yukt/core';
import { AgentResult } from '@yukt/shared';

export class PlannerAgent implements Agent {
  id = 'planner';
  name = 'Planner';
  description = 'Creates implementation plans';

  constructor(private runtime: AgentRuntime) {}

  async execute(context: AgentContext): Promise<AgentResult> {
    context.contextBuilder.addSystemPrompt(SYSTEM_PROMPTS.planner);
    
    // Planner specific context configuration could happen here
    const result = await this.runtime.runAgent(this, context);
    
    // Save to memory
    if (result.status === 'completed') {
      context.memory.addDecision(`Generated plan: ${result.output.substring(0, 50)}...`);
    }

    return result;
  }
}
