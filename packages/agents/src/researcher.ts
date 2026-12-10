import { Agent, AgentContext, AgentRuntime, SYSTEM_PROMPTS } from '@yukt/core';
import { AgentResult } from '@yukt/shared';

export class ResearcherAgent implements Agent {
  id = 'researcher';
  name = 'Researcher';
  description = 'Searches for current information';

  constructor(private runtime: AgentRuntime) {}

  async execute(context: AgentContext): Promise<AgentResult> {
    context.contextBuilder.addSystemPrompt(SYSTEM_PROMPTS.researcher);
    
    return await this.runtime.runAgent(this, context);
  }
}
