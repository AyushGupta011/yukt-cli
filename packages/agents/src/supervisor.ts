import { Agent, AgentContext, AgentRuntime, SYSTEM_PROMPTS } from '@yukt/core';
import { AgentResult } from '@yukt/shared';

export class SupervisorAgent implements Agent {
  id = 'supervisor';
  name = 'Supervisor';
  description = 'Orchestrates the coding workflow';

  constructor(private runtime: AgentRuntime) {}

  async execute(context: AgentContext): Promise<AgentResult> {
    context.contextBuilder.addSystemPrompt(SYSTEM_PROMPTS.supervisor);
    context.memory.setTask(context.userRequest);
    context.taskState.status = 'coding';

    return this.runtime.runAgent(this, context);
  }
}
