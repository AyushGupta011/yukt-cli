import { Agent, AgentContext, AgentRuntime, SYSTEM_PROMPTS } from '@yukt/core';
import { AgentResult } from '@yukt/shared';

export class ReviewerAgent implements Agent {
  id = 'reviewer';
  name = 'Reviewer';
  description = 'Reviews code changes';

  constructor(private runtime: AgentRuntime) {}

  async execute(context: AgentContext): Promise<AgentResult> {
    context.contextBuilder.addSystemPrompt(SYSTEM_PROMPTS.reviewer);
    
    return await this.runtime.runAgent(this, context);
  }
}
