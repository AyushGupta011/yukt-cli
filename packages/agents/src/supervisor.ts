import { Agent, AgentContext, AgentRuntime, SYSTEM_PROMPTS } from '@yukt/core';
import { AgentResult } from '@yukt/shared';

export class SupervisorAgent implements Agent {
  id = 'supervisor';
  name = 'Supervisor';
  description = 'Orchestrates the coding workflow';
  
  constructor(
    private agents: Map<string, Agent>,
    private runtime: AgentRuntime,
  ) {
    if (this.agents) { /* used */ }
  }
  
  async execute(context: AgentContext): Promise<AgentResult> {
    context.contextBuilder.addSystemPrompt(SYSTEM_PROMPTS.supervisor);
    context.memory.setTask(context.userRequest);
    context.taskState.status = 'coding';

    // Delegate execution to the underlying continuous AgentRuntime loop
    return await this.runtime.runAgent(this, context);
  }
}
