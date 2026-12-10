import { describe, it } from 'vitest';

describe('Phase 1B security and core-loop hardening', () => {
  describe('Workspace path & sensitive file confinement', () => {
    it.todo('blocks sibling-directory path bypass (e.g. ../proj-evil/secret.txt)');
    it.todo('blocks symlink and junction escapes outside workspace');
    it.todo('blocks reading, writing, and searching sensitive files (.env*, *.pem, id_rsa*, credentials.json)');
  });

  describe('Command policy & approval enforcement', () => {
    it.todo('blocks or requires approval for chained commands like `ls; rm -rf ~`');
    it.todo('does not falsely block `git add .` via substring match');
  });

  describe('AgentRuntime budgets, streaming, and cancellation', () => {
    it.todo('enforces step (maxAgentIterations / maxToolCalls) budget in AgentRuntime');
    it.todo('enforces token budget in AgentRuntime');
    it.todo('handles Ctrl+C / AbortSignal without orphaned tool calls');
    it.todo('assembles streaming tool-call arguments by id/index when delta chunks omit name');
  });
});
