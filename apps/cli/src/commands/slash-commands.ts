import { AppContext } from '../bootstrap/index.js';

export interface SlashCommand {
  description: string;
  handler: (args: string, context: AppContext) => Promise<string | void>;
}

export const COMMANDS: Record<string, SlashCommand> = {
  '/help': {
    description: 'Show available commands',
    handler: async () => {
      const lines = [
        'Available commands:',
        ...Object.entries(COMMANDS).map(([cmd, c]) => `  ${cmd.padEnd(20)} ${c.description}`)
      ];
      return lines.join('\n');
    }
  },

  '/model': {
    description: 'Set default model (e.g. /model claude-3-5-sonnet-20241022)',
    handler: async (args, context) => {
      if (!args.trim()) return 'Usage: /model <model-id>';
      await context.configManager.setDefaultModel(args.trim());
      return `Default model set to: ${args.trim()}`;
    }
  },

  '/models': {
    description: 'List all available models',
    handler: async (_args, context) => {
      const models = context.modelRegistry.list();
      if (models.length === 0) return 'No models available. Check your API keys with /status.';
      const lines = ['Available models:', ...models.map(m => `  ${m.provider}/${m.id} (${m.costTier})`)];
      return lines.join('\n');
    }
  },

  '/connect': {
    description: 'Add a provider API key or ${ENV_VAR} reference (e.g. /connect groq ${GROQ_API_KEY})',
    handler: async (args, context) => {
      const parts = args.trim().split(/\s+/).filter(Boolean);
      const provider = parts[0];
      const apiKey = parts[1];
      if (!provider || (provider !== 'ollama' && !apiKey)) {
        return 'Usage: `/connect <provider> <api-key-or-${ENV_VAR}>` (or `/connect ollama`)';
      }
      if (provider === 'ollama' && !apiKey) {
        const res = await context.connectProvider(provider);
        return res.message;
      }
      const { FileCredentialStore, isEnvVarReference } = await import('@yukt/config');
      const credentials = new FileCredentialStore(context.options.configDir);
      credentials.set(provider, apiKey!);
      const credPath = `\`${credentials.getFilePath()}\``;
      const note = isEnvVarReference(apiKey!)
        ? `Saved env reference \`${apiKey}\` for ${provider} in ${credPath}.`
        : `Warning: stored plaintext key for ${provider} at ${credPath} (mode 0600 on Unix). Prefer env var references like \`\${${provider.toUpperCase()}_API_KEY}\`.`;
      const result = await context.connectProvider(provider, apiKey);
      return `${note}\n${result.message}`;
    }
  },

  '/provider': {
    description: 'Show configured providers',
    handler: async (_args, context) => {
      const health = await context.providerRegistry.healthCheck();
      const lines = ['Provider status:', ...health.map(h =>
        `  ${h.provider.padEnd(12)} ${h.available ? '✓' : '✗'} ${h.available ? `(${h.models} models, ${h.latencyMs}ms)` : h.error || 'unavailable'}`
      )];
      return lines.join('\n');
    }
  },

  '/status': {
    description: 'Show current session status',
    handler: async (_args, context) => {
      const health = await context.providerRegistry.healthCheck();
      const available = health.filter(h => h.available).length;
      const models = context.modelRegistry.list().length;
      const tools = context.toolGateway.list().length;
      return [
        `Session: ${context.sessionId}`,
        `Workspace: ${context.directory}`,
        `Providers: ${available}/${health.length} available`,
        `Models: ${models} registered`,
        `Tools: ${tools} loaded`,
      ].join('\n');
    }
  },

  '/budget': {
    description: 'Show active iteration, tool, token, cost, and time limits',
    handler: async (_args, context) => {
      const limits = context.safetyLayer.getBudgetLimits();
      const usage = context.safetyLayer.getBudgetUsage();
      const totalTokens = usage.tokens.promptTokens + usage.tokens.completionTokens;
      const elapsedSec = Math.round(context.safetyLayer.getActiveTimeMs() / 1000);
      const timeLimitSec =
        limits.maxTimeMs !== undefined ? `${Math.round(limits.maxTimeMs / 1000)}s` : 'unlimited';
      const source = context.iterationLimitSource ?? 'default';
      return [
        'Active budget & usage:',
        `  Iterations:  ${usage.agentIterations}/${limits.maxAgentIterations ?? 'unlimited'} (source: ${source})`,
        `  Tool calls:  ${usage.toolCalls}/${limits.maxToolCalls ?? 'unlimited'}`,
        `  Tokens:      ${totalTokens}/${limits.maxTokens ?? 'unlimited'} (session)`,
        `  Cost:        $${usage.costUsd.toFixed(4)}/${limits.maxCostUsd !== undefined ? `$${limits.maxCostUsd.toFixed(4)}` : 'unlimited'} (session)`,
        `  Wall time:   ${elapsedSec}s/${timeLimitSec} (session active)`,
      ].join('\n');
    }
  },

  '/agents': {
    description: 'List agents and their roles',
    handler: async (_args, context) => {
      const agentList = Array.from(context.agents.entries());
      const lines = ['Agents:', ...agentList.map(([id, a]) => `  ${id.padEnd(12)} ${a.description}`)];
      return lines.join('\n');
    }
  },

  '/tools': {
    description: 'List available tools',
    handler: async (_args, context) => {
      const tools = context.toolGateway.list();
      const lines = ['Tools:', ...tools.map(t => `  ${t.name.padEnd(25)} ${t.description}`)];
      return lines.join('\n');
    }
  },

  '/sessions': {
    description: 'List recent sessions',
    handler: async (_args, context) => {
      if (!context.persistence) {
        return `Session history requires database. Current session: ${context.sessionId}`;
      }
      const sessions = context.persistence.sessions.findRecentWithStats(15);
      if (sessions.length === 0) {
        return `No saved sessions yet. Current session: ${context.sessionId}`;
      }
      const lines = [
        'Recent sessions:',
        ...sessions.map(
          (s) =>
            `  ${s.id}  ${s.status.padEnd(10)} ${s.model.padEnd(24)} msgs=${String(s.messageCount).padEnd(4)} cost=$${s.costUsd.toFixed(4)}  ${s.workspace}`,
        ),
      ];
      return lines.join('\n');
    }
  },

  '/resume': {
    description: 'Resume the latest or specified session (e.g. /resume [sessionId])',
    handler: async (args, context) => {
      const res = context.resumeSession(args.trim() || undefined);
      return res.message;
    }
  },

  '/plan': {
    description: 'Show the current task plan',
    handler: async (_args, _context) => {
      // Context doesn't hold task state directly; this is per-run
      return 'No active plan. Start a task first.';
    }
  },

  '/diff': {
    description: 'Show diff of workspace changes since this session started',
    handler: async (_args, context) => {
      return context.snapshotManager.diffSinceStart();
    }
  },

  '/git': {
    description: 'Run a git command (e.g. /git status)',
    handler: async (args, context) => {
      if (!args.trim()) return 'Usage: /git <command> (e.g. /git status)';
      try {
        const { execFile } = await import('child_process');
        const { promisify } = await import('util');
        const { buildHardenedGitArgs, buildHardenedGitEnv } = await import('@yukt/tools');
        const execFileAsync = promisify(execFile);
        const gitArgs = args.trim().split(/\s+/);
        const { stdout, stderr } = await execFileAsync('git', buildHardenedGitArgs(gitArgs), {
          cwd: context.directory,
          env: buildHardenedGitEnv(process.env),
          encoding: 'utf8',
        });
        return stdout || stderr || '(no output)';
      } catch (err: unknown) {
        const execErr = err as { stderr?: string; message?: string };
        return `Git error: ${execErr.stderr || execErr.message || String(err)}`;
      }
    }
  },

  '/test': {
    description: 'Run the project test suite',
    handler: async (_args, context) => {
      try {
        const { execSync } = await import('child_process');
        const fs = await import('fs/promises');
        const path = await import('path');
        const pkgJson = JSON.parse(
          await fs.readFile(path.join(context.directory, 'package.json'), 'utf8'),
        ) as { scripts?: { test?: string } };
        const testCmd = pkgJson.scripts?.test;
        if (!testCmd) return 'No test script found in package.json.';
        const output = execSync(testCmd, { cwd: context.directory, encoding: 'utf8', timeout: 60000 });
        return output;
      } catch (err: unknown) {
        const execErr = err as { stderr?: string; stdout?: string; message?: string };
        return `Tests failed:\n${execErr.stderr || execErr.stdout || execErr.message || String(err)}`;
      }
    }
  },

  '/checkpoints': {
    description: 'List session snapshots / checkpoints created this session',
    handler: async (_args, context) => {
      const cps = context.persistence?.checkpoints.findBySessionId(context.sessionId) ?? [];
      if (cps.length === 0) {
        return 'No snapshots created yet in this session (created before first modifying tool call).';
      }
      return [
        'Session snapshots:',
        ...cps.map(
          (cp) =>
            `  ${cp.id.slice(0, 8)}  ${cp.gitRef.slice(0, 14).padEnd(16)} ${cp.description}  (${cp.createdAt.toISOString()})`,
        ),
      ].join('\n');
    }
  },

  '/undo': {
    description: 'Restore workspace to the last session snapshot (git snapshot or file backup)',
    handler: async (_args, context) => {
      const result = await context.snapshotManager.restoreLastSnapshot();
      if (result.restored && result.snapshotId) {
        context.eventBus.emit({
          type: 'checkpoint.restored',
          sessionId: context.sessionId,
          checkpointId: result.snapshotId,
          timestamp: new Date(),
        });
      }
      return result.message;
    }
  },

  '/compact': {
    description: 'Compact conversation context (clear old tool outputs and summarize older turns)',
    handler: async (_args, context) => {
      const res = await context.compactContext();
      if (!res.compacted) {
        return `Nothing to compact (${res.afterTokens} tokens used).`;
      }
      return `Compacted context: ${res.beforeTokens} -> ${res.afterTokens} tokens (${res.clearedToolOutputs} tool outputs cleared, ${res.summarizedCount} messages summarized).`;
    }
  },

  '/clear': {
    description: 'Clear conversation context',
    handler: async (_args, context) => {
      context.clearContext();
      return 'Context cleared. Start a new task.';
    }
  },

  '/settings': {
    description: 'Show current settings',
    handler: async (_args, context) => {
      const config = context.configManager.getConfig();
      return JSON.stringify({ ...config, providers: config.providers.map(p => ({ ...p, apiKey: p.apiKey ? '***' : undefined })) }, null, 2);
    }
  },

  '/exit': {
    description: 'Exit yukt',
    handler: async () => {
      process.exit(0);
    }
  },
};

export async function handleCommand(input: string, context: AppContext): Promise<string | void> {
  const parts = input.trim().split(' ');
  const cmd = parts[0] as string;
  const args = parts.slice(1).join(' ');

  const command = COMMANDS[cmd];
  if (command) {
    try {
      return await command.handler(args, context);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return `Error executing ${cmd}: ${context.safetyLayer.validateOutput(msg)}`;
    }
  } else {
    return `Unknown command: ${cmd}. Type /help for a list of commands.`;
  }
}
