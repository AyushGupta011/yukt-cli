import { AgentRuntime, Agent } from '@yukt/core';
import { SupervisorAgent } from './supervisor.js';
import { PlannerAgent } from './planner.js';
import { CoderAgent } from './coder.js';
import { TesterAgent } from './tester.js';
import { DebuggerAgent } from './debugger.js';
import { ReviewerAgent } from './reviewer.js';
import { ResearcherAgent } from './researcher.js';

export * from './supervisor.js';
export * from './planner.js';
export * from './coder.js';
export * from './tester.js';
export * from './debugger.js';
export * from './reviewer.js';
export * from './researcher.js';

export function createAgents(runtime: AgentRuntime): Map<string, Agent> {
  const agents = new Map<string, Agent>();
  
  agents.set('planner', new PlannerAgent(runtime));
  agents.set('coder', new CoderAgent(runtime));
  agents.set('tester', new TesterAgent(runtime));
  agents.set('debugger', new DebuggerAgent(runtime));
  agents.set('reviewer', new ReviewerAgent(runtime));
  agents.set('researcher', new ResearcherAgent(runtime));
  
  // Supervisor needs access to the other agents
  agents.set('supervisor', new SupervisorAgent(agents, runtime));
  
  return agents;
}
