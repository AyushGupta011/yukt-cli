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
    description: 'Add a provider API key (e.g. /connect anthropic sk-...)',
    handler: async (args, _context) => {
      const parts = args.trim().split(' ');
      if (parts.length < 2) return 'Usage: /connect <provider> <api-key>';
      const [provider, apiKey] = parts;
      // Store credential in credential store via config manager
      const credentials = new (await import('@yukt/config')).FileCredentialStore();
      credentials.set(provider!, apiKey!);
      return `API key saved for provider: ${provider}. Restart yukt to connect.`;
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
    handler: async (_args, _context) => {
      return 'Session history requires database. Current session: active.';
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
    description: 'Show git diff of changes made this session',
    handler: async (_args, context) => {
      try {
        const { execSync } = await import('child_process');
        const diff = execSync('git diff', { cwd: context.directory, encoding: 'utf8' });
        return diff || 'No changes to show.';
      } catch {
        return 'Not a git repository or git not available.';
      }
    }
  },

  '/git': {
    description: 'Run a git command (e.g. /git status)',
    handler: async (args, context) => {
      if (!args.trim()) return 'Usage: /git <command> (e.g. /git status)';
      try {
        const { execSync } = await import('child_process');
        const output = execSync(`git ${args}`, { cwd: context.directory, encoding: 'utf8' });
        return output || '(no output)';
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
    description: 'List git checkpoints created this session',
    handler: async (_args, context) => {
      try {
        const { execSync } = await import('child_process');
        const log = execSync('git log --oneline -10', { cwd: context.directory, encoding: 'utf8' });
        return `Recent commits:\n${log}`;
      } catch {
        return 'Not a git repository.';
      }
    }
  },

  '/undo': {
    description: 'Undo last git checkpoint (git reset --soft HEAD~1)',
    handler: async (_args, context) => {
      try {
        const { execSync } = await import('child_process');
        execSync('git reset --soft HEAD~1', { cwd: context.directory });
        return 'Undid last commit. Changes are staged and preserved.';
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return `Undo failed: ${msg}`;
      }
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
      return `Error executing ${cmd}: ${msg}`;
    }
  } else {
    return `Unknown command: ${cmd}. Type /help for a list of commands.`;
  }
}
