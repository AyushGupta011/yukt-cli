import { describe, it, expect, vi } from 'vitest';
import { ToolGateway, PolicyEngine } from '@yukt/tools';
import { AutoPermissionManager } from '@yukt/tools';
import { z } from 'zod';
import type { Tool, ToolContext } from '@yukt/tools';
import type { ToolResult, RiskLevel } from '@yukt/shared';

function makeContext(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    sessionId: 'test-session',
    workspaceDir: '/workspace',
    signal: new AbortController().signal,
    permissions: new AutoPermissionManager(),
    logger: console as any,
    ...overrides,
  };
}

function makeTool(name: string, risk: RiskLevel = 'safe', requiresApproval = false): Tool {
  return {
    name,
    description: `${name} tool`,
    inputSchema: z.object({ input: z.string() }),
    policy: {
      riskLevel: risk,
      requiresApproval,
      filesystemAccess: false,
      networkAccess: false,
      destructive: false,
      timeoutMs: 5000,
      maxOutputBytes: 10000,
    },
    execute: vi.fn().mockResolvedValue({
      success: true,
      output: `${name} executed`,
      durationMs: 10,
    } satisfies ToolResult),
  };
}

describe('ToolGateway', () => {
  it('registers and lists tools', () => {
    const policyEngine = new PolicyEngine();
    const gateway = new ToolGateway(policyEngine);
    gateway.register(makeTool('read_file'));
    gateway.register(makeTool('write_file'));
    expect(gateway.list()).toHaveLength(2);
  });

  it('throws on duplicate registration', () => {
    const gateway = new ToolGateway(new PolicyEngine());
    gateway.register(makeTool('read_file'));
    expect(() => gateway.register(makeTool('read_file'))).toThrow('already registered');
  });

  it('executes a tool and returns result', async () => {
    const gateway = new ToolGateway(new PolicyEngine());
    const tool = makeTool('echo');
    gateway.register(tool);
    const result = await gateway.execute('echo', { input: 'hello' }, makeContext());
    expect(result.success).toBe(true);
    expect(result.output).toBe('echo executed');
  });

  it('returns error for unknown tool', async () => {
    const gateway = new ToolGateway(new PolicyEngine());
    const result = await gateway.execute('nonexistent', {}, makeContext());
    expect(result.success).toBe(false);
    expect(result.error).toContain('not found');
  });

  it('blocks tool with invalid input schema', async () => {
    const gateway = new ToolGateway(new PolicyEngine());
    gateway.register(makeTool('read_file'));
    // Pass wrong type for input field
    const result = await gateway.execute('read_file', { input: 42 }, makeContext());
    // Zod will throw a validation error
    expect(result.success).toBe(false);
  });
});

describe('AutoPermissionManager', () => {
  it('always allows', async () => {
    const mgr = new AutoPermissionManager();
    const action = await mgr.check(makeTool('echo', 'high', true), {});
    expect(action).toBe('allow');
  });
});
