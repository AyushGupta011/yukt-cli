import React from 'react';
import { randomUUID } from 'crypto';
import { render } from 'ink';
import path from 'path';
import { App, AppController } from '@yukt/tui';
import { bootstrap, AppContext } from '../bootstrap/index.js';
import { handleCommand } from './slash-commands.js';
import { SupervisorAgent } from '@yukt/agents';
import { Tool } from '@yukt/tools';

export interface InteractiveOptions {
  model?: string;
  free?: boolean;
  resume?: string;
  mode?: string;
  debug?: boolean;
  directory?: string;
}

export async function startInteractive(options: InteractiveOptions) {
  const dir = options.directory ? path.resolve(options.directory) : process.cwd();

  // Bootstrap all services
  let appContext: AppContext;
  try {
    appContext = await bootstrap({ ...options, directory: dir });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[yukt] Failed to initialize: ${msg}`);
    if (options.debug) console.error(err);
    process.exit(1);
  }

  const { agents, eventBus, safetyLayer, createAgentContext } = appContext;
  const supervisor = agents.get('supervisor') as SupervisorAgent;
  const workspaceName = path.basename(dir);

  // The selected model name (will be updated as model is selected)
  let currentModelName = options.model || 'auto';

  // Track pending permission request resolvers so TUI callbacks can resolve them
  let pendingPermissionResolve: ((action: 'allow' | 'allow_session' | 'deny' | 'block') => void) | null = null;

  // Controller reference — populated once React renders
  let tuiController: AppController | null = null;
  let activeAbortController: AbortController | null = null;

  // Wire EventBus → TUI updates
  eventBus.on('agent.started', (e) => {
    tuiController?.updateAgent(e.agentName, 'running');
  });

  eventBus.on('agent.completed', (e) => {
    tuiController?.updateAgent(e.agentId, 'completed');
    tuiController?.addTokens(e.result.tokensUsed.totalTokens);
  });

  eventBus.on('agent.failed', (e) => {
    tuiController?.updateAgent(e.agentId, 'failed');
  });

  eventBus.on('tool.started', (e) => {
    const id = `${e.toolName}-${Date.now()}`;
    tuiController?.addToolExecution({ id, name: e.toolName, status: 'running', message: `Running ${e.toolName}...` });
    tuiController?.incrementToolCalls();
  });

  eventBus.on('tool.completed', (e) => {
    // Mark latest matching tool as success
    const id = `${e.toolName}-${Date.now()}`;
    tuiController?.updateTool(id, 'success', `✓ ${e.toolName}`);
  });

  eventBus.on('tool.failed', (e) => {
    const id = `${e.toolName}-${Date.now()}`;
    tuiController?.updateTool(id, 'error', `✗ ${e.toolName}: ${e.error}`);
  });

  eventBus.on('context.updated', (e) => {
    tuiController?.setContextMeter(e.totalTokens, e.maxTokens);
  });

  // Permission handler — the bridge between DefaultPermissionManager and the TUI
  const onPermissionRequest = async (
    tool: Tool,
    _input: unknown,
    description: string
  ): Promise<'allow' | 'allow_session' | 'deny' | 'block'> => {
    return new Promise((resolve) => {
      pendingPermissionResolve = resolve;
      tuiController?.requestPermission(tool.name, description);
    });
  };

  // Submit handler — called when user types a prompt and presses Enter
  const onSubmitPrompt = (prompt: string, controller: AppController) => {
    tuiController = controller;

    if (prompt.startsWith('/')) {
      // Handle slash command
      handleCommand(prompt, appContext).then((output) => {
        if (output) {
          controller.addMessage({ id: randomUUID(), role: 'assistant', content: output });
        }
      });
      return;
    }

    // Run agent pipeline
    controller.setProcessing(true);
    controller.clearStream();
    controller.addMessage({ id: randomUUID(), role: 'user', content: prompt });

    // Pipeline runs silently — no agent status display

    const abortController = new AbortController();
    activeAbortController = abortController;

    createAgentContext(
      prompt,
      abortController.signal,
      (chunk) => controller.appendStream(chunk),
      onPermissionRequest
    ).then(async (agentContext) => {
      currentModelName = agentContext.model.id;

      try {
        const result = await supervisor.execute(agentContext);

        controller.setStreaming(false);
        controller.setProcessing(false);

        if (result.status === 'cancelled') {
          controller.clearStream();
          controller.addMessage({ id: randomUUID(), role: 'system', content: 'Run interrupted by user.' });
        } else if (result.status === 'failed' || result.status === 'budget_exceeded') {
          controller.setError(`Task ${result.status}: ${safetyLayer.validateOutput(result.error || '')}`);
        } else {
          // Move final output to messages
          controller.clearStream();
          controller.addMessage({
            id: randomUUID(),
            role: 'assistant',
            content: safetyLayer.validateOutput(result.output),
          });
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Unknown error';
        controller.setProcessing(false);
        controller.setStreaming(false);
        controller.setError(safetyLayer.validateOutput(msg));
      } finally {
        if (activeAbortController === abortController) {
          activeAbortController = null;
        }
      }
    }).catch((err) => {
      if (activeAbortController === abortController) {
        activeAbortController = null;
      }
      controller.setProcessing(false);
      controller.setError(`Initialization error: ${err.message}`);
    });
  };

  // Permission response from TUI
  const onPermissionResponse = (response: 'allow' | 'allow_session' | 'deny', _toolName: string) => {
    if (pendingPermissionResolve) {
      pendingPermissionResolve(response);
      pendingPermissionResolve = null;
    }
    tuiController?.clearPermission();
  };

  // Check provider availability and warn
  const availableProviders = await appContext.providerRegistry.getAvailable();
  if (availableProviders.length === 0) {
    console.error(
      '\n[yukt] Warning: No LLM providers configured.\n' +
      'Set at least one of: ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY, GROQ_API_KEY\n' +
      'Or run a local Ollama instance. Then restart yukt.\n'
    );
  }

  // Render the TUI
  const modelsList = appContext.modelRegistry.list();
  const availableModels = modelsList.map(m => ({ label: `${m.provider}/${m.id} (${m.costTier})`, value: m.id }));

  const onCancelRun = () => {
    if (activeAbortController && !activeAbortController.signal.aborted) {
      activeAbortController.abort();
      if (pendingPermissionResolve) {
        pendingPermissionResolve('deny');
        pendingPermissionResolve = null;
        tuiController?.clearPermission();
      }
    }
  };

  const { waitUntilExit } = render(
    React.createElement(App, {
      model: currentModelName,
      workspaceName,
      onSubmitPrompt,
      onPermissionResponse,
      onCancelRun,
      startTime: new Date(),
      maxContextTokens: appContext.configManager.getConfig().context.maxTokens,
      availableModels,
    })
  );

  // First Ctrl+C cancels active run; second Ctrl+C (or when idle) exits cleanly
  process.on('SIGINT', () => {
    if (activeAbortController && !activeAbortController.signal.aborted) {
      onCancelRun();
      return;
    }
    process.exit(130);
  });

  await waitUntilExit();
}
