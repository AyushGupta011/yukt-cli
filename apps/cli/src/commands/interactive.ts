import React from 'react';
import { randomUUID } from 'crypto';
import { render } from 'ink';
import path from 'path';
import { App, AppController } from '@yukt/tui';
import { bootstrap, AppContext, BootstrapOptions, createTtyTrustPrompt } from '../bootstrap/index.js';
import { handleCommand } from './slash-commands.js';
import { SupervisorAgent } from '@yukt/agents';
import { AgentContext } from '@yukt/core';
import { Tool } from '@yukt/tools';

export interface InteractivePromptHooks {
  onPermissionRequest?: (
    tool: Tool,
    input: unknown,
    description: string,
  ) => Promise<'allow' | 'allow_session' | 'deny' | 'block'>;
  onContinueIterations?: AgentContext['onIterationLimitReached'];
  abortController?: AbortController;
  onModelChanged?: (modelId: string) => void;
}

export async function executeInteractivePrompt(
  prompt: string,
  appContext: AppContext,
  controller: AppController,
  hooks: InteractivePromptHooks = {},
): Promise<void> {
  const { agents, safetyLayer, createAgentContext } = appContext;
  const supervisor = agents.get('supervisor') as SupervisorAgent;

  const formatAvailableModels = () =>
    appContext.modelRegistry
      .list()
      .map((m) => ({ label: `${m.provider}/${m.id} (${m.costTier})`, value: m.id }));

  if (prompt.startsWith('/')) {
    const output = await handleCommand(prompt, appContext);
    const refreshedModels = formatAvailableModels();
    controller.setAvailableModels(refreshedModels);

    if (prompt.startsWith('/model ')) {
      const updatedDefault = appContext.configManager.getDefaultModel();
      if (updatedDefault) {
        appContext.options.model = updatedDefault;
        controller.setActiveModel(updatedDefault);
        hooks.onModelChanged?.(updatedDefault);
      }
    } else if (refreshedModels.length > 0 && !appContext.options.model) {
      const firstModel = refreshedModels[0]!.value;
      controller.setActiveModel(firstModel);
      hooks.onModelChanged?.(firstModel);
    }

    if (output) {
      controller.addMessage({ id: randomUUID(), role: 'assistant', content: output });
    }
    return;
  }

  const trimmedPrompt = prompt.trim();
  const isContinueShortcut = trimmedPrompt.toLowerCase() === 'continue';
  if (isContinueShortcut && !appContext.hasConversationHistory()) {
    const resumeRes = appContext.resumeSession();
    if (!resumeRes.resumed) {
      controller.addMessage({
        id: randomUUID(),
        role: 'system',
        content: resumeRes.message,
      });
      return;
    }
    controller.addMessage({
      id: randomUUID(),
      role: 'system',
      content: resumeRes.message,
    });
  }

  const effectivePrompt = isContinueShortcut
    ? 'Continue the previous task from where it stopped.'
    : prompt;

  controller.setProcessing(true);
  controller.clearStream();
  controller.addMessage({ id: randomUUID(), role: 'user', content: prompt });

  const currentLimits = safetyLayer.getBudgetLimits();
  controller.updateIterationBudget(0, currentLimits.maxAgentIterations);

  const abortController = hooks.abortController ?? new AbortController();

  try {
    const agentContext = await createAgentContext(
      effectivePrompt,
      abortController.signal,
      (chunk) => controller.appendStream(chunk),
      hooks.onPermissionRequest,
    );
    hooks.onModelChanged?.(agentContext.model.id);
    agentContext.onIterationLimitReached = hooks.onContinueIterations;

    const result = await supervisor.execute(agentContext);

    controller.setStreaming(false);
    controller.setProcessing(false);

    if (result.status === 'cancelled') {
      controller.clearStream();
      controller.addMessage({ id: randomUUID(), role: 'system', content: 'Run interrupted by user.' });
    } else if (result.status === 'failed' || result.status === 'budget_exceeded') {
      controller.setError(`Task ${result.status}: ${safetyLayer.validateOutput(result.error || '')}`);
    } else {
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
  }
}

export interface InteractiveOptions {
  model?: string;
  free?: boolean;
  resume?: string | boolean;
  mode?: string;
  maxSteps?: number;
  trust?: boolean;
  trustPrompt?: BootstrapOptions['trustPrompt'];
  sandbox?: boolean;
  debug?: boolean;
  directory?: string;
  configDir?: string;
}

export async function initializeInteractiveSession(options: InteractiveOptions): Promise<AppContext> {
  const dir = options.directory ? path.resolve(options.directory) : process.cwd();
  return bootstrap({
    ...options,
    directory: dir,
    trustPrompt: options.trustPrompt ?? createTtyTrustPrompt(),
  });
}

export async function startInteractive(options: InteractiveOptions) {
  const dir = options.directory ? path.resolve(options.directory) : process.cwd();

  // Bootstrap all services
  let appContext: AppContext;
  try {
    appContext = await initializeInteractiveSession(options);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[yukt] Failed to initialize: ${msg}`);
    if (options.debug) console.error(err);
    process.exit(1);
  }

  const { eventBus } = appContext;
  const workspaceName = path.basename(dir);

  // The selected model name (will be updated as model is selected)
  let currentModelName = options.model || appContext.configManager.getDefaultModel() || 'auto';
  const effectiveMode = options.mode || appContext.configManager.getMode() || 'edit';

  // Track pending permission & continuation request resolvers so TUI callbacks can resolve them
  let pendingPermissionResolve: ((action: 'allow' | 'allow_session' | 'deny' | 'block') => void) | null = null;
  let pendingContinueResolve: ((shouldContinue: boolean) => void) | null = null;

  // Controller reference — populated once React renders
  let tuiController: AppController | null = null;
  let activeAbortController: AbortController | null = null;
  const activeToolQueues = new Map<string, string[]>();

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

  eventBus.on('model.request.completed', (e) => {
    tuiController?.addCost(e.costUsd, e.costKnown);
  });

  eventBus.on('tool.started', (e) => {
    const id = e.toolCallId || `${e.toolName}-${randomUUID()}`;
    const queue = activeToolQueues.get(e.toolName) ?? [];
    queue.push(id);
    activeToolQueues.set(e.toolName, queue);
    tuiController?.addToolExecution({ id, name: e.toolName, status: 'running', message: `Running ${e.toolName}...` });
    tuiController?.incrementToolCalls();
  });

  eventBus.on('tool.completed', (e) => {
    const queue = activeToolQueues.get(e.toolName);
    const id = e.toolCallId || queue?.shift();
    if (id) {
      if (e.toolCallId && queue) {
        const idx = queue.indexOf(e.toolCallId);
        if (idx >= 0) queue.splice(idx, 1);
      }
      tuiController?.updateTool(id, 'success', `✓ ${e.toolName}`);
    }
  });

  eventBus.on('tool.failed', (e) => {
    const queue = activeToolQueues.get(e.toolName);
    const id = e.toolCallId || queue?.shift();
    if (id) {
      if (e.toolCallId && queue) {
        const idx = queue.indexOf(e.toolCallId);
        if (idx >= 0) queue.splice(idx, 1);
      }
      tuiController?.updateTool(id, 'error', `✗ ${e.toolName}: ${e.error}`);
    }
  });

  eventBus.on('context.updated', (e) => {
    tuiController?.setContextMeter(e.totalTokens, e.maxTokens);
  });

  eventBus.on('todo.updated', (e) => {
    tuiController?.setTodos(e.todos);
  });

  eventBus.on('budget.event', (e) => {
    if (e.iterationsUsed !== undefined) {
      tuiController?.updateIterationBudget(e.iterationsUsed, e.iterationsLimit);
    }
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

  const formatAvailableModels = () =>
    appContext.modelRegistry
      .list()
      .map((m) => ({ label: `${m.provider}/${m.id} (${m.costTier})`, value: m.id }));

  const defaultContinuePrompt: NonNullable<AgentContext['onIterationLimitReached']> = async (info) => {
    return new Promise<boolean>((resolve) => {
      pendingContinueResolve = resolve;
      tuiController?.requestContinueIterations({
        used: info.used,
        limit: info.limit,
        defaultExtension: info.defaultExtension,
        filesChanged: info.filesChanged,
        todos: info.todos,
        lastAction: info.lastAction,
      });
    });
  };

  // Submit handler — called when user types a prompt and presses Enter
  const onSubmitPrompt = (prompt: string, controller: AppController) => {
    tuiController = controller;
    const abortController = new AbortController();
    activeAbortController = abortController;

    void executeInteractivePrompt(prompt, appContext, controller, {
      onPermissionRequest,
      onContinueIterations: defaultContinuePrompt,
      abortController,
      onModelChanged: (nextModel) => {
        currentModelName = nextModel;
      },
    }).finally(() => {
      if (activeAbortController === abortController) {
        activeAbortController = null;
      }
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

  const onContinueResponse = (shouldContinue: boolean) => {
    if (pendingContinueResolve) {
      pendingContinueResolve(shouldContinue);
      pendingContinueResolve = null;
    }
    tuiController?.clearContinueRequest();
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
  const availableModels = formatAvailableModels();

  const onSelectModel = (modelId: string) => {
    currentModelName = modelId;
    appContext.options.model = modelId;
    void appContext.configManager.setDefaultModel(modelId);
  };

  const onCancelRun = () => {
    if (activeAbortController && !activeAbortController.signal.aborted) {
      activeAbortController.abort();
      if (pendingPermissionResolve) {
        pendingPermissionResolve('deny');
        pendingPermissionResolve = null;
        tuiController?.clearPermission();
      }
      if (pendingContinueResolve) {
        pendingContinueResolve(false);
        pendingContinueResolve = null;
        tuiController?.clearContinueRequest();
      }
    }
  };

  const resumedInitialMessages = appContext.resumed
    ? appContext.initialMessages
        .filter((m): m is typeof m & { role: 'user' | 'assistant' | 'system' } =>
          m.role === 'user' || m.role === 'assistant' || m.role === 'system',
        )
        .filter((m) => Boolean(m.content && m.content.trim()))
        .map((m) => ({
          id: (m as { id?: string }).id || randomUUID(),
          role: m.role,
          content: m.content,
        }))
    : undefined;

  const { waitUntilExit } = render(
    React.createElement(App, {
      initialState:
        resumedInitialMessages || appContext.initialTodos.length > 0
          ? {
              ...(resumedInitialMessages ? { messages: resumedInitialMessages } : {}),
              ...(appContext.initialTodos.length > 0 ? { todos: appContext.initialTodos } : {}),
            }
          : undefined,
      model: currentModelName,
      mode: effectiveMode,
      workspaceName,
      onSubmitPrompt,
      onPermissionResponse,
      onContinueResponse,
      onCancelRun,
      onSelectModel,
      startTime: new Date(),
      maxContextTokens: appContext.configManager.getConfig().context.maxTokens,
      maxIterations: appContext.safetyLayer.getBudgetLimits().maxAgentIterations,
      availableModels,
    })
  );

  // First Ctrl+C cancels active run; second Ctrl+C (or when idle) exits cleanly
  process.on('SIGINT', () => {
    if (activeAbortController && !activeAbortController.signal.aborted) {
      onCancelRun();
      return;
    }
    void appContext.shutdown().finally(() => process.exit(130));
  });

  await waitUntilExit();
  await appContext.shutdown();
}
