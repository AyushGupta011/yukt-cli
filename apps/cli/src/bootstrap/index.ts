import { randomUUID } from 'crypto';
import readline from 'readline';
import {
  ConfigManager,
  FileCredentialStore,
  getSessionsDbPath,
  isEnvVarReference,
  ProjectTrustStore,
  ProviderConfig,
  resolveSecretValue,
} from '@yukt/config';
import { Database, ToolCallRecord } from '@yukt/storage';
import {
  AnthropicProvider,
  GeminiProvider,
  OpenAIProvider,
  GroqProvider,
  OllamaProvider,
  NvidiaProvider,
  GenericOpenAIProvider,
  LLMProvider,
  ModelRegistry,
  ProviderRegistry,
  ModelRouter,
} from '@yukt/models';
import {
  ToolGateway,
  PolicyEngine,
  McpClientManager,
  createDefaultTools,
  DefaultPermissionManager,
  AutoPermissionManager,
  PermissionManager,
  Tool,
} from '@yukt/tools';
import {
  InputSafetyFilter,
  OutputSafetyFilter,
  SecretDetector,
  CommandClassifier,
  WorkspaceGuard,
  PromptInjectionDetector,
  BudgetEnforcer,
  SafetyLayer,
} from '@yukt/safety';
import { ContextBuilder, ContextMemory, CompactResult } from '@yukt/context';
import {
  AgentLogger,
  AgentRuntime,
  AgentContext,
  SessionPersistence,
  SessionTraceLogger,
  TaskState,
  WorkspaceSnapshotManager,
  compactAgentContext,
} from '@yukt/core';
import { createAgents } from '@yukt/agents';
import {
  createLogger,
  DEFAULT_HEADLESS_MAX_ITERATIONS,
  DEFAULT_INTERACTIVE_MAX_ITERATIONS,
  EventBus,
  Message,
  TodoItem,
} from '@yukt/shared';
import type { ExecutionMode } from '@yukt/shared';

export interface BootstrapOptions {
  model?: string;
  provider?: string;
  free?: boolean;
  resume?: string | boolean;
  mode?: string;
  yes?: boolean;
  json?: boolean;
  headless?: boolean;
  trust?: boolean;
  trustPrompt?: (info: {
    directory: string;
    configPath: string;
    reason: 'untrusted' | 'changed';
    hash: string;
  }) => Promise<boolean>;
  sandbox?: boolean;
  sandboxImage?: string;
  maxSteps?: number;
  maxCost?: number;
  debug?: boolean;
  directory?: string;
  configDir?: string;
}

export interface TtyTrustPromptIo {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  isTTY?: boolean;
}

export function createTtyTrustPrompt(
  io?: TtyTrustPromptIo,
): NonNullable<BootstrapOptions['trustPrompt']> {
  return async ({ directory, configPath, reason }) => {
    const inputStream = io?.input ?? process.stdin;
    const outputStream = io?.output ?? process.stderr;
    const isTty = io?.isTTY ?? Boolean((inputStream as { isTTY?: boolean }).isTTY);
    if (!isTty) {
      return false;
    }
    const rl = readline.createInterface({ input: inputStream, output: outputStream });
    try {
      const label =
        reason === 'changed'
          ? `Project config changed since last approval (${configPath}).`
          : `Untrusted project configuration detected (${configPath}).`;
      const answer = await new Promise<string>((resolve) => {
        rl.question(
          `\n[yukt] ${label}\nAllow .yukt/config.json in "${directory}" to configure providers/MCP servers? [y/N]: `,
          (ans) => resolve(ans),
        );
      });
      return /^y(es)?$/i.test(answer.trim());
    } finally {
      rl.close();
    }
  };
}

export type IterationLimitSource = 'default' | 'user config' | '--max-steps';

export interface AppContext {
  directory: string;
  sessionId: string;
  resumed: boolean;
  initialMessages: Message[];
  initialTodos: TodoItem[];
  tracePath: string;
  iterationLimitSource: IterationLimitSource;
  options: BootstrapOptions;
  logger: AgentLogger;
  // Core services
  configManager: ConfigManager;
  providerRegistry: ProviderRegistry;
  modelRegistry: ModelRegistry;
  modelRouter: ModelRouter;
  policyEngine: PolicyEngine;
  toolGateway: ToolGateway;
  mcpManager: McpClientManager;
  safetyLayer: SafetyLayer;
  eventBus: EventBus;
  agentRuntime: AgentRuntime;
  agents: ReturnType<typeof createAgents>;
  permissionManager: PermissionManager;
  db?: Database;
  persistence?: SessionPersistence;
  snapshotManager: WorkspaceSnapshotManager;
  traceLogger: SessionTraceLogger;
  compactContext: () => Promise<CompactResult>;
  clearContext: () => void;
  hasConversationHistory: () => boolean;
  resumeSession: (targetSessionId?: string) => { resumed: boolean; sessionId?: string; message: string };
  connectProvider: (
    providerId: string,
    apiKey?: string,
    opts?: { type?: ProviderConfig['type']; baseUrl?: string; name?: string },
  ) => Promise<{ connected: boolean; modelsCount: number; message: string }>;
  shutdown: () => Promise<void>;
  // Factory for creating a fresh AgentContext per task
  createAgentContext: (
    userRequest: string,
    signal: AbortSignal,
    onStream: (content: string) => void,
    onPermissionRequest?: (tool: Tool, input: unknown, description: string) => Promise<'allow' | 'allow_session' | 'deny' | 'block'>
  ) => Promise<AgentContext>;
}

const BUILTIN_ENV_BY_TYPE: Record<ProviderConfig['type'], string | undefined> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  gemini: 'GEMINI_API_KEY',
  groq: 'GROQ_API_KEY',
  nvidia: 'NVIDIA_API_KEY',
  'openai-compatible': undefined,
  ollama: undefined,
};

const SUPPORTED_PROVIDER_TYPES = new Set<ProviderConfig['type']>([
  'ollama',
  'groq',
  'nvidia',
  'openai',
  'anthropic',
  'gemini',
  'openai-compatible',
]);

function createProviderInstance(opts: {
  id: string;
  type: ProviderConfig['type'];
  name?: string;
  apiKey?: string;
  baseUrl?: string;
}): LLMProvider | undefined {
  let provider: LLMProvider;
  switch (opts.type) {
    case 'anthropic':
      if (!opts.apiKey) return undefined;
      provider = new AnthropicProvider(opts.apiKey, opts.baseUrl);
      break;
    case 'openai':
      if (!opts.apiKey) return undefined;
      provider = new OpenAIProvider(opts.apiKey);
      break;
    case 'gemini':
      if (!opts.apiKey) return undefined;
      provider = new GeminiProvider(opts.apiKey, opts.baseUrl);
      break;
    case 'groq':
      if (!opts.apiKey) return undefined;
      provider = new GroqProvider(opts.apiKey);
      break;
    case 'nvidia':
      if (!opts.apiKey) return undefined;
      provider = new NvidiaProvider(opts.apiKey, opts.baseUrl);
      break;
    case 'openai-compatible':
      if (!opts.baseUrl) return undefined;
      provider = new GenericOpenAIProvider(opts.id, opts.name || opts.id, opts.baseUrl, opts.apiKey || '');
      break;
    case 'ollama': {
      const defaultOllamaUrl = `${process.env.OLLAMA_URL || 'http://localhost:11434'}/v1`;
      provider = new OllamaProvider(opts.baseUrl || defaultOllamaUrl);
      break;
    }
    default:
      return undefined;
  }
  provider.id = opts.id;
  if (opts.name) {
    provider.name = opts.name;
  }
  return provider;
}

export async function bootstrap(options: BootstrapOptions): Promise<AppContext> {
  const directory = options.directory || process.cwd();
  const logger = createLogger('yukt', { debug: options.debug, silent: options.json });

  // ─── 1. Config & Project Trust Boundary ──────────────────────────────────
  const trustStore = new ProjectTrustStore(options.configDir);
  const trustStatus = trustStore.checkTrust(directory);
  let projectTrusted = false;

  if (trustStatus.hasConfig) {
    if (options.trust === true) {
      await trustStore.trustProject(directory);
      projectTrusted = true;
    } else if (trustStatus.trusted) {
      projectTrusted = true;
    } else if (options.headless) {
      throw new Error(
        `Refusing untrusted project configuration at "${trustStatus.configPath}" (${trustStatus.reason}). Inspect it and pass --trust if you trust this directory.`,
      );
    } else if (options.trust === false) {
      projectTrusted = false;
    } else if (options.trustPrompt) {
      const approved = await options.trustPrompt({
        directory,
        configPath: trustStatus.configPath,
        reason: trustStatus.reason === 'changed' ? 'changed' : 'untrusted',
        hash: trustStatus.hash ?? '',
      });
      if (approved) {
        await trustStore.trustProject(directory);
        projectTrusted = true;
      }
    } else {
      projectTrusted = false;
    }
  } else if (options.trust === true) {
    projectTrusted = true;
  }

  const configManager = await ConfigManager.create(options.configDir);
  const projectConfig = await configManager.loadProjectConfig(directory, {
    trusted: projectTrusted,
  });
  const baseLimits = projectConfig.limits;
  const userMaxAgentIterations = configManager.getLimits().maxAgentIterations;
  const iterationLimitSource: IterationLimitSource =
    options.maxSteps !== undefined
      ? '--max-steps'
      : userMaxAgentIterations !== undefined
        ? 'user config'
        : 'default';
  const effectiveMaxAgentIterations =
    options.maxSteps ??
    userMaxAgentIterations ??
    (options.headless ? DEFAULT_HEADLESS_MAX_ITERATIONS : DEFAULT_INTERACTIVE_MAX_ITERATIONS);
  const limits = {
    ...baseLimits,
    maxAgentIterations: effectiveMaxAgentIterations,
    ...(options.maxCost !== undefined ? { maxCostUsd: options.maxCost } : {}),
  };
  const mode = (
    options.yes ? 'auto' : options.mode || projectConfig.mode || 'edit'
  ) as ExecutionMode;

  const credentials = new FileCredentialStore(options.configDir);

  // ─── 2. Storage / SQLite ─────────────────────────────────────────────────
  let db: Database | undefined;
  let persistence: SessionPersistence | undefined;
  try {
    db = new Database(getSessionsDbPath(options.configDir));
    db.initialize();
    persistence = new SessionPersistence(db);
  } catch (err) {
    logger.warn({ err }, 'Storage initialization failed');
  }

  // ─── 3. Providers ────────────────────────────────────────────────────────
  const providerRegistry = new ProviderRegistry();

  // Helper: get API key from env or credential store, expanding ${ENV_VAR} references
  const getKey = (envVar: string, providerId: string): string | undefined =>
    process.env[envVar] || credentials.get(providerId);

  const geminiKey = getKey('GEMINI_API_KEY', 'gemini') || getKey('GOOGLE_API_KEY', 'gemini');
  if (geminiKey) {
    const provider = new GeminiProvider(geminiKey);
    await provider.initialize();
    providerRegistry.register(provider);
  }

  const groqKey = getKey('GROQ_API_KEY', 'groq');
  if (groqKey) {
    const provider = new GroqProvider(groqKey);
    await provider.initialize();
    providerRegistry.register(provider);
  }

  const anthropicKey = getKey('ANTHROPIC_API_KEY', 'anthropic');
  if (anthropicKey && !anthropicKey.includes('sk-ant-api03-...')) {
    const provider = new AnthropicProvider(anthropicKey);
    await provider.initialize();
    providerRegistry.register(provider);
  }

  const openaiKey = getKey('OPENAI_API_KEY', 'openai');
  if (openaiKey && !openaiKey.includes('sk-...')) {
    const provider = new OpenAIProvider(openaiKey);
    await provider.initialize();
    providerRegistry.register(provider);
  }

  const nvidiaKey = getKey('NVIDIA_API_KEY', 'nvidia');
  if (nvidiaKey) {
    const provider = new NvidiaProvider(nvidiaKey);
    await provider.initialize();
    providerRegistry.register(provider);
  }

  // Ollama is always available (local, no key needed)
  try {
    const ollamaBaseUrl = process.env.OLLAMA_URL || 'http://localhost:11434';
    const ollamaProvider = new OllamaProvider(`${ollamaBaseUrl}/v1`);
    await ollamaProvider.initialize();
    if (await ollamaProvider.isAvailable()) {
      providerRegistry.register(ollamaProvider);
    }
  } catch {
    // Ollama not running — skip silently
  }

  // Also register any providers from user/project config
  for (const pc of projectConfig.providers) {
    if (!pc.enabled) continue;
    const existingProvider = providerRegistry.get(pc.id);
    if (existingProvider) continue;

    const apiKey =
      resolveSecretValue(pc.apiKey) ||
      credentials.get(pc.id) ||
      getKey(`${pc.type.toUpperCase().replace(/-/g, '_')}_API_KEY`, pc.id);

    try {
      const provider = createProviderInstance({
        id: pc.id,
        type: pc.type,
        name: pc.name,
        apiKey,
        baseUrl: pc.baseUrl,
      });
      if (!provider) continue;
      await provider.initialize();
      if (await provider.isAvailable()) {
        providerRegistry.register(provider);
      }
    } catch (err) {
      logger.debug({ provider: pc.id, err }, 'Configured provider failed to initialize');
    }
  }

  // ─── 4. Model Registry ───────────────────────────────────────────────────
  const modelRegistry = new ModelRegistry();
  await modelRegistry.refreshFromProviders(providerRegistry);
  const modelRouter = new ModelRouter(modelRegistry, providerRegistry);

  // ─── 5. Safety Layer ─────────────────────────────────────────────────────
  const safetyLayer = new SafetyLayer(
    new InputSafetyFilter(),
    new OutputSafetyFilter(new SecretDetector()),
    new CommandClassifier(),
    new WorkspaceGuard(directory),
    new PromptInjectionDetector(),
    new BudgetEnforcer({
      maxToolCalls: limits.maxToolCalls,
      maxAgentIterations: limits.maxAgentIterations,
      maxTimeMs: limits.maxRuntimeSeconds * 1000,
      maxTokens: limits.maxTokens,
      maxCostUsd: limits.maxCostUsd,
    })
  );

  // ─── 6. Tool Gateway & YAML Policy + MCP Client ─────────────────────────
  const policyEngine = PolicyEngine.fromWorkspace({
    workspaceDir: directory,
    configDir: options.configDir,
    trustedDirectory: projectTrusted,
  });
  const toolGateway = new ToolGateway(policyEngine, safetyLayer);
  const defaultTools = createDefaultTools(policyEngine);
  for (const tool of defaultTools) {
    toolGateway.register(tool);
  }

  const mcpManager = new McpClientManager();
  if (projectConfig.mcp.servers.length > 0) {
    const mcpTools = await mcpManager.connectAll(projectConfig.mcp.servers, {
      onError: (serverName, error) => {
        logger.warn({ server: serverName, error: error.message }, 'MCP server failed to connect');
      },
    });
    for (const mcpTool of mcpTools) {
      toolGateway.register(mcpTool);
    }
  }

  // ─── 7. Event Bus & Trace Logger ─────────────────────────────────────────
  const eventBus = new EventBus();

  // ─── 8. Session Resolution & Resume ──────────────────────────────────────
  let sessionId: string;
  let resumed = false;
  const conversationMessages: Message[] = [];
  const sessionTodos: TodoItem[] = [];
  const sessionContextBuilder = new ContextBuilder(projectConfig.context.maxTokens);
  const sessionMemory = new ContextMemory();
  const completedToolCalls = new Map<string, ToolCallRecord>();

  if (options.resume) {
    if (!persistence) {
      throw new Error('Cannot resume session: SQLite session storage is unavailable.');
    }
    const targetSession =
      options.resume === true
        ? persistence.findLatestSession()
        : persistence.sessions.findById(options.resume);
    if (!targetSession) {
      throw new Error(
        options.resume === true
          ? 'No previous sessions found to resume.'
          : `Session not found: ${options.resume}`,
      );
    }
    sessionId = targetSession.id;
    const restored = persistence.loadSession(sessionId);
    if (restored) {
      resumed = true;
      conversationMessages.push(...restored.messages);
      if (restored.todos) {
        sessionTodos.push(...restored.todos);
      }
      if (restored.summary) {
        sessionContextBuilder.setSummary(restored.summary);
      }
      for (const [k, v] of restored.completedToolCalls.entries()) {
        completedToolCalls.set(k, v);
      }
    }
  } else {
    sessionId = randomUUID();
  }

  let traceLogger = new SessionTraceLogger(sessionId, options.configDir);
  eventBus.onAny((event) => {
    traceLogger.handleEvent(event);
  });

  let snapshotManager = new WorkspaceSnapshotManager(sessionId, directory, {
    configDir: options.configDir,
    checkpointRepo: persistence?.checkpoints,
    onWarn: (warning) => logger.warn({ sessionId }, warning),
  });
  if (resumed && persistence) {
    const restored = persistence.loadSession(sessionId);
    if (restored) {
      snapshotManager.hydrateFromRecords(restored.checkpoints, restored.initialSnapshotRef);
    }
  }

  // ─── 9. Agent Runtime & Supervisor ───────────────────────────────────────
  const agentRuntime = new AgentRuntime(toolGateway, eventBus);
  const agents = createAgents(agentRuntime);

  // ─── 10. Default permission manager ──────────────────────────────────────
  const permissionManager: PermissionManager =
    mode === 'auto'
      ? new AutoPermissionManager()
      : new DefaultPermissionManager(async () => 'deny', projectConfig.permissions.default, mode);

  // ─── 11. Persistent conversation state & context factory ─────────────────
  let lastAgentContext: AgentContext | undefined;

  const compactContext = async (): Promise<CompactResult> => {
    if (lastAgentContext) {
      return compactAgentContext(lastAgentContext, eventBus, true);
    }
    const controller = new AbortController();
    const { provider, model } = await modelRouter.route({
      taskComplexity: 'moderate',
      requiresTools: false,
      requiresStreaming: false,
      requiresVision: false,
      preferredProvider: options.provider,
      preferredModel: options.model,
      freeMode: options.free || false,
    });
    const tempCtx: AgentContext = {
      sessionId,
      userRequest: '',
      taskState: { status: 'pending', filesChanged: [], debugAttempts: 0 },
      workspace: directory,
      toolGateway,
      provider,
      model,
      modelRouter,
      contextConfig: {
        maxTokens: projectConfig.context.maxTokens,
        compactThresholdRatio: projectConfig.context.compactThresholdRatio,
        keepRecentMessages: projectConfig.context.keepRecentMessages,
        summaryModel: projectConfig.context.summaryModel,
      },
      pricing: projectConfig.pricing,
      persistence,
      snapshotManager,
      traceLogger,
      completedToolCalls,
      safety: safetyLayer,
      memory: sessionMemory,
      contextBuilder: sessionContextBuilder,
      mode,
      signal: controller.signal,
      limits,
      sandbox: options.sandbox,
      sandboxImage: options.sandboxImage,
      todos: sessionTodos,
      messages: conversationMessages,
      permissions: permissionManager,
      logger,
      onEvent: (event) => eventBus.emit(event),
      onStream: () => {},
    };
    const res = await compactAgentContext(tempCtx, eventBus, true);
    if (res.compacted) {
      persistence?.checkpointMessages(sessionId, conversationMessages, {
        summary: sessionContextBuilder.getSummary(),
      });
    }
    return res;
  };

  const clearContext = (): void => {
    conversationMessages.length = 0;
    sessionContextBuilder.clear();
    persistence?.checkpointMessages(sessionId, conversationMessages, { summary: undefined });
    eventBus.emit({
      type: 'context.updated',
      sessionId,
      systemTokens: sessionContextBuilder.getTokenCount(),
      historyTokens: 0,
      totalTokens: sessionContextBuilder.getTokenCount(),
      maxTokens: projectConfig.context.maxTokens,
      compacted: false,
      timestamp: new Date(),
    });
  };

  const connectProvider = async (
    providerId: string,
    apiKey?: string,
    opts?: { type?: ProviderConfig['type']; baseUrl?: string; name?: string },
  ): Promise<{ connected: boolean; modelsCount: number; message: string }> => {
    const normalizedId = providerId.trim();
    const existingCfg = configManager.getProvider(normalizedId) ?? projectConfig.providers.find((p) => p.id === normalizedId);
    const providerType = (opts?.type ?? existingCfg?.type ?? normalizedId) as ProviderConfig['type'];

    if (!SUPPORTED_PROVIDER_TYPES.has(providerType)) {
      return {
        connected: false,
        modelsCount: 0,
        message: `Unsupported provider "${normalizedId}". Supported: openai, anthropic, gemini, groq, nvidia, ollama, openai-compatible.`,
      };
    }

    const envVarName = BUILTIN_ENV_BY_TYPE[providerType];
    const resolvedKey =
      resolveSecretValue(apiKey) ||
      credentials.get(normalizedId) ||
      (envVarName ? process.env[envVarName] : undefined);

    if (providerType !== 'ollama' && providerType !== 'openai-compatible' && !resolvedKey) {
      if (apiKey && isEnvVarReference(apiKey)) {
        return {
          connected: false,
          modelsCount: 0,
          message: `Saved reference \`${apiKey}\`, but that environment variable is not set in this shell. Export it and restart yukt.`,
        };
      }
      return {
        connected: false,
        modelsCount: 0,
        message: `Missing API key for ${normalizedId}.`,
      };
    }

    const provider = createProviderInstance({
      id: normalizedId,
      type: providerType,
      name: opts?.name ?? existingCfg?.name,
      apiKey: resolvedKey,
      baseUrl: opts?.baseUrl ?? existingCfg?.baseUrl,
    });

    if (!provider) {
      return {
        connected: false,
        modelsCount: 0,
        message: `Could not configure provider "${normalizedId}" (missing required base URL or API key).`,
      };
    }

    try {
      await provider.initialize();
      const available = await provider.isAvailable();
      if (!available) {
        return {
          connected: false,
          modelsCount: 0,
          message: `Credentials saved for ${normalizedId}, but connectivity check failed. Verify your API key or network and run \`/provider\`.`,
        };
      }
      providerRegistry.register(provider);
      await modelRegistry.refreshFromProviders(providerRegistry);
      const modelsCount = modelRegistry.findByProvider(provider.id).length;
      return {
        connected: true,
        modelsCount,
        message: `Connected ${provider.name} (${modelsCount} models loaded). Use \`/models\` to select a model.`,
      };
    } catch (err: unknown) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const withoutLiteralKey =
        resolvedKey && resolvedKey.length >= 4
          ? rawMsg.split(resolvedKey).join('[REDACTED_KEY]')
          : rawMsg;
      return {
        connected: false,
        modelsCount: 0,
        message: `Credentials saved for ${normalizedId}, but connection failed: ${safetyLayer.validateOutput(withoutLiteralKey)}`,
      };
    }
  };

  const createAgentContext = async (
    userRequest: string,
    signal: AbortSignal,
    onStream: (content: string) => void,
    onPermissionRequest?: (tool: Tool, input: unknown, description: string) => Promise<'allow' | 'allow_session' | 'deny' | 'block'>
  ): Promise<AgentContext> => {
    safetyLayer.resetTaskBudget();
    const preferredModel = options.model || configManager.getDefaultModel() || projectConfig.defaultModel;
    const { provider, model } = await modelRouter.route({
      taskComplexity: 'moderate',
      requiresTools: true,
      requiresStreaming: true,
      requiresVision: false,
      preferredProvider: options.provider,
      preferredModel,
      freeMode: options.free || false,
    });

    const askHandler = onPermissionRequest ?? (async () => 'deny' as const);
    const taskPermManager: PermissionManager =
      mode === 'auto'
        ? new AutoPermissionManager()
        : new DefaultPermissionManager(askHandler, projectConfig.permissions.default, mode);

    sessionContextBuilder.setModel(model.id);
    if (userRequest.trim()) {
      conversationMessages.push({ role: 'user', content: userRequest });
    }

    persistence?.ensureSession({
      sessionId,
      workspace: directory,
      model: model.id,
      status: 'active',
    });
    persistence?.checkpointMessages(sessionId, conversationMessages, {
      summary: sessionContextBuilder.getSummary(),
      initialSnapshotRef: snapshotManager.getInitialSnapshotRef(),
    });

    const taskState: TaskState = {
      status: 'pending',
      filesChanged: [],
      debugAttempts: 0,
    };

    const agentContext: AgentContext = {
      sessionId,
      userRequest,
      taskState,
      workspace: directory,
      toolGateway,
      provider,
      model,
      modelRouter,
      contextConfig: {
        maxTokens: projectConfig.context.maxTokens,
        compactThresholdRatio: projectConfig.context.compactThresholdRatio,
        keepRecentMessages: projectConfig.context.keepRecentMessages,
        summaryModel: projectConfig.context.summaryModel,
      },
      pricing: projectConfig.pricing,
      persistence,
      snapshotManager,
      traceLogger,
      completedToolCalls,
      safety: safetyLayer,
      memory: sessionMemory,
      contextBuilder: sessionContextBuilder,
      mode,
      signal,
      limits,
      sandbox: options.sandbox,
      sandboxImage: options.sandboxImage,
      todos: sessionTodos,
      messages: conversationMessages,
      permissions: taskPermManager,
      logger,
      onEvent: (event) => eventBus.emit(event),
      onStream,
    };
    lastAgentContext = agentContext;
    return agentContext;
  };

  const hasConversationHistory = (): boolean => conversationMessages.length > 0;

  const appContextHolder: { current?: AppContext } = {};

  const resumeSession = (
    targetSessionId?: string,
  ): { resumed: boolean; sessionId?: string; message: string } => {
    if (!persistence) {
      return { resumed: false, message: 'Cannot resume session: SQLite session storage is unavailable.' };
    }
    const targetSession = targetSessionId
      ? persistence.sessions.findById(targetSessionId)
      : persistence.findLatestSession();
    if (!targetSession) {
      return {
        resumed: false,
        message: targetSessionId
          ? `Session not found: ${targetSessionId}`
          : 'No previous sessions found to resume.',
      };
    }

    const restored = persistence.loadSession(targetSession.id);
    if (!restored) {
      return { resumed: false, message: `Failed to load session: ${targetSession.id}` };
    }

    sessionId = targetSession.id;
    resumed = true;
    conversationMessages.splice(0, conversationMessages.length, ...restored.messages);
    sessionTodos.splice(0, sessionTodos.length, ...(restored.todos ?? []));
    sessionContextBuilder.clear();
    if (restored.summary) {
      sessionContextBuilder.setSummary(restored.summary);
    }
    completedToolCalls.clear();
    for (const [k, v] of restored.completedToolCalls.entries()) {
      completedToolCalls.set(k, v);
    }

    traceLogger = new SessionTraceLogger(sessionId, options.configDir);
    snapshotManager = new WorkspaceSnapshotManager(sessionId, directory, {
      configDir: options.configDir,
      checkpointRepo: persistence.checkpoints,
      onWarn: (warning) => logger.warn({ sessionId }, warning),
    });
    snapshotManager.hydrateFromRecords(restored.checkpoints, restored.initialSnapshotRef);

    if (appContextHolder.current) {
      appContextHolder.current.sessionId = sessionId;
      appContextHolder.current.resumed = true;
      appContextHolder.current.initialMessages = [...conversationMessages];
      appContextHolder.current.initialTodos = [...sessionTodos];
      appContextHolder.current.tracePath = traceLogger.getTracePath();
      appContextHolder.current.snapshotManager = snapshotManager;
      appContextHolder.current.traceLogger = traceLogger;
    }

    eventBus.emit({
      type: 'todo.updated',
      sessionId,
      todos: [...sessionTodos],
      timestamp: new Date(),
    });
    eventBus.emit({
      type: 'context.updated',
      sessionId,
      systemTokens: sessionContextBuilder.getTokenCount(),
      historyTokens: 0,
      totalTokens: sessionContextBuilder.getTokenCount(),
      maxTokens: projectConfig.context.maxTokens,
      compacted: false,
      timestamp: new Date(),
    });

    return {
      resumed: true,
      sessionId,
      message: `Resumed session ${sessionId} (${conversationMessages.length} messages, ${sessionTodos.length} todos).`,
    };
  };

  const shutdown = async (): Promise<void> => {
    await mcpManager.closeAll();
    try {
      db?.close();
    } catch {
      // Ignore already closed DB
    }
  };

  const appContextObj: AppContext = {
    directory,
    sessionId,
    resumed,
    initialMessages: [...conversationMessages],
    initialTodos: [...sessionTodos],
    tracePath: traceLogger.getTracePath(),
    iterationLimitSource,
    options,
    logger,
    configManager,
    providerRegistry,
    modelRegistry,
    modelRouter,
    policyEngine,
    toolGateway,
    mcpManager,
    safetyLayer,
    eventBus,
    agentRuntime,
    agents,
    permissionManager,
    db,
    persistence,
    snapshotManager,
    traceLogger,
    compactContext,
    clearContext,
    hasConversationHistory,
    resumeSession,
    connectProvider,
    shutdown,
    createAgentContext,
  };
  appContextHolder.current = appContextObj;
  return appContextObj;
}
