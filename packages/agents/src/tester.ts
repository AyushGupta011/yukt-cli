import { Agent, AgentContext, AgentRuntime, SYSTEM_PROMPTS } from '@yukt/core';
import { AgentResult } from '@yukt/shared';

export class TesterAgent implements Agent {
  id = 'tester';
  name = 'Tester';
  description = 'Discovers and runs test suite';

  constructor(private runtime: AgentRuntime) {}

  async execute(context: AgentContext): Promise<AgentResult> {
    context.contextBuilder.addSystemPrompt(SYSTEM_PROMPTS.tester);
    
    // Injecting explicit instruction to output TESTS_PASSED if tests pass
    context.contextBuilder.addUserMessage("Run the tests for the project. If all tests pass, make sure to include the exact string 'TESTS_PASSED' in your final output.");

    const result = await this.runtime.runAgent(this, context);
    return result;
  }
}
