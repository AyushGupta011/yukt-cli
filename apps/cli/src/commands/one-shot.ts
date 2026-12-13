import { bootstrap, createTtyTrustPrompt } from '../bootstrap/index.js';
import { SupervisorAgent } from '@yukt/agents';
import type { PermissionAction, Tool } from '@yukt/tools';
import path from 'path';
import readline from 'readline';

export interface OneShotOptions {
  model?: string;
  provider?: string;
  free?: boolean;
  resume?: string | boolean;
  mode?: string;
  maxSteps?: number;
  trust?: boolean;
  sandbox?: boolean;
  debug?: boolean;
  directory?: string;
}

export async function runOneShot(prompt: string, options: OneShotOptions) {
  const dir = options.directory ? path.resolve(options.directory) : process.cwd();

  let appContext;
  try {
    appContext = await bootstrap({
      ...options,
      directory: dir,
      trustPrompt: createTtyTrustPrompt(),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[yukt] Failed to initialize: ${msg}`);
    if (options.debug) console.error(err);
    process.exit(1);
  }

  const { agents, createAgentContext } = appContext;
  const supervisor = agents.get('supervisor') as SupervisorAgent;

  if (!supervisor) {
    console.error('[yukt] Internal error: supervisor agent not found.');
    process.exit(1);
  }

  // Check that at least one provider is available
  const available = await appContext.providerRegistry.getAvailable();
  if (available.length === 0) {
    console.error(
      '[yukt] No LLM providers available.\n' +
      'Set at least one API key:\n' +
      '  ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY, GROQ_API_KEY\n' +
      'Or run a local Ollama instance.'
    );
    process.exit(1);
  }

  const controller = new AbortController();
  process.on('SIGINT', () => controller.abort());
  process.on('SIGTERM', () => controller.abort());

  // Stream output directly to stdout (already redacted by AgentRuntime, safeguard here too)
  const onStream = (chunk: string) => {
    process.stdout.write(appContext.safetyLayer.validateOutput(chunk));
  };

  console.log(`\nYukt v${(await import('@yukt/shared')).APP_VERSION} — running in workspace: ${path.basename(dir)}\n`);

  const onPermissionRequest = async (
    _tool: Tool,
    _input: unknown,
    description: string,
  ): Promise<PermissionAction> => {
    if (!process.stdin.isTTY) {
      return 'deny';
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    return new Promise<PermissionAction>((resolve) => {
      rl.question(`\n[yukt] Permission required for ${description}\nAllow? [y] once / [s] session / [n] deny: `, (answer) => {
        rl.close();
        const normalized = answer.trim().toLowerCase();
        if (normalized === 'y' || normalized === 'yes') resolve('allow');
        else if (normalized === 's' || normalized === 'session') resolve('allow_session');
        else resolve('deny');
      });
    });
  };

  let agentContext;
  try {
    agentContext = await createAgentContext(prompt, controller.signal, onStream, onPermissionRequest);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[yukt] Failed to create agent context: ${msg}`);
    process.exit(1);
  }

  try {
    const result = await supervisor.execute(agentContext);

    if (result.status === 'cancelled' || controller.signal.aborted) {
      console.log('\n[yukt] Interrupted.');
      process.exit(130);
    }

    if (result.status === 'failed' || result.status === 'budget_exceeded') {
      console.error(`\n[yukt] Task ${result.status}: ${appContext.safetyLayer.validateOutput(result.error || '')}`);
      process.exit(result.status === 'budget_exceeded' ? 2 : 1);
    }

    console.log(`\n\nCompleted in ${(result.durationMs / 1000).toFixed(1)}s`);
    console.log(`Tokens used: ${result.tokensUsed.totalTokens}`);
    if (result.costKnown && result.costUsd !== null && result.costUsd !== undefined) {
      console.log(`Cost: $${result.costUsd.toFixed(4)}`);
    } else if (result.costKnown === false) {
      console.log('Cost: unknown (model pricing not configured)');
    }
    if (result.filesChanged.length > 0) {
      console.log(`Files changed: ${result.filesChanged.join(', ')}`);
    }

    await appContext.shutdown();
    process.exit(0);
  } catch (err: unknown) {
    const isCancel = (err instanceof Error && err.name === 'CancellationError') || controller.signal.aborted;
    if (isCancel) {
      console.log('\n[yukt] Interrupted.');
      process.exit(130);
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`\n[yukt] Unexpected error: ${msg}`);
    if (options.debug) console.error(err);
    process.exit(1);
  }
}
