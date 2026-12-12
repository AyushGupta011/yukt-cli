import { Agent, AgentRuntime } from '@yukt/core';
import { SupervisorAgent } from './supervisor.js';

export * from './supervisor.js';

export function createAgents(runtime: AgentRuntime): Map<string, Agent> {
  const agents = new Map<string, Agent>();
  agents.set('supervisor', new SupervisorAgent(runtime));
  return agents;
}
