import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { Box, useInput } from 'ink';
import { TodoItem } from '@yukt/shared';
import { AgentStatus } from './components/AgentPipeline.js';
import { MessageList, Message } from './components/MessageList.js';
import { StreamingOutput } from './components/StreamingOutput.js';
import { ToolStatus, ToolExecution } from './components/ToolStatus.js';
import { TodoList } from './components/TodoList.js';
import { PermissionPrompt } from './components/PermissionPrompt.js';
import { ContinuePrompt } from './components/ContinuePrompt.js';
import { InputPrompt } from './components/InputPrompt.js';
import { StatusBar } from './components/StatusBar.js';
import { ErrorDisplay } from './components/ErrorDisplay.js';
import { SplashView } from './components/SplashView.js';
import { SelectDialog } from './components/SelectDialog.js';
import { InputDialog } from './components/InputDialog.js';

export interface ContinuePromptRequest {
  used: number;
  limit: number;
  defaultExtension: number;
  filesChanged: string[];
  todos: TodoItem[];
  lastAction: string;
}

export interface AppState {
  messages: Message[];
  agents: AgentStatus[];
  tools: ToolExecution[];
  todos: TodoItem[];
  streamingContent: string;
  isStreaming: boolean;
  isProcessing: boolean;
  permissionRequest: { command: string; toolName: string } | null;
  continueRequest: ContinuePromptRequest | null;
  error: Error | string | null;
  tokenUsage: number;
  costUsd: number;
  costUnknown: boolean;
  mode: string;
  contextTokens: number;
  maxContextTokens: number;
  elapsedMs: number;
  toolCallCount: number;
  iterationsUsed: number;
  iterationsLimit?: number;
}

export interface AppController {
  addMessage: (message: Message) => void;
  setAgents: (agents: AgentStatus[]) => void;
  updateAgent: (name: string, status: AgentStatus['status']) => void;
  addToolExecution: (tool: ToolExecution) => void;
  updateTool: (id: string, status: ToolExecution['status'], message: string) => void;
  setTodos: (todos: TodoItem[]) => void;
  appendStream: (chunk: string) => void;
  setStreaming: (streaming: boolean) => void;
  clearStream: () => void;
  setProcessing: (processing: boolean) => void;
  requestPermission: (toolName: string, command: string) => void;
  clearPermission: () => void;
  requestContinueIterations: (request: ContinuePromptRequest) => void;
  clearContinueRequest: () => void;
  setError: (error: Error | string | null) => void;
  clearError: () => void;
  addTokens: (count: number) => void;
  addCost: (usd: number | null | undefined, known?: boolean) => void;
  setMode: (mode: string) => void;
  setContextMeter: (tokens: number, maxTokens: number) => void;
  incrementToolCalls: () => void;
  updateIterationBudget: (used: number, limit?: number) => void;
  setAvailableModels: (models: { label: string; value: string }[]) => void;
  setActiveModel: (model: string) => void;
}

export interface AppProps {
  initialState?: Partial<AppState>;
  onSubmitPrompt: (prompt: string, controller: AppController) => void;
  onPermissionResponse: (response: 'allow' | 'allow_session' | 'deny', toolName: string) => void;
  onContinueResponse?: (shouldContinue: boolean) => void;
  onCancelRun?: () => void;
  onSelectModel?: (modelId: string) => void;
  model: string;
  mode?: string;
  workspaceName: string;
  startTime?: Date;
  maxContextTokens?: number;
  maxIterations?: number;
  availableModels?: { label: string; value: string }[];
}

const AGENTS = ['code native', 'planner', 'build', 'reviewer', 'researcher'];
const EMPTY_MODELS: { label: string; value: string }[] = [];
const STREAM_FLUSH_INTERVAL_MS = 90;

export const App: React.FC<AppProps> = ({
  initialState,
  onSubmitPrompt,
  onPermissionResponse,
  onContinueResponse,
  onCancelRun,
  onSelectModel,
  model,
  mode = 'edit',
  workspaceName,
  startTime,
  maxContextTokens = 50000,
  maxIterations,
  availableModels = EMPTY_MODELS,
}) => {
  const [activeModel, setActiveModel] = useState<string>(model);
  const [models, setModels] = useState<{ label: string; value: string }[]>(availableModels);
  const [selectedAgentIndex, setSelectedAgentIndex] = useState(0);
  const selectedAgent = AGENTS[selectedAgentIndex] ?? 'code native';
  const activeAgentRef = useRef(selectedAgent);
  const activeModelRef = useRef(activeModel);
  activeAgentRef.current = selectedAgent;
  activeModelRef.current = activeModel;

  const sessionStartMsRef = useRef<number>(startTime ? startTime.getTime() : Date.now());
  const pendingStreamRef = useRef<string>('');
  const streamFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setModels((prev) => {
      if (
        prev.length === availableModels.length &&
        prev.every((m, idx) => m.value === availableModels[idx]?.value && m.label === availableModels[idx]?.label)
      ) {
        return prev;
      }
      return availableModels;
    });
  }, [availableModels]);

  const [state, setState] = useState<AppState>({
    messages: [],
    agents: [],
    tools: [],
    todos: [],
    streamingContent: '',
    isStreaming: false,
    isProcessing: false,
    permissionRequest: null,
    continueRequest: null,
    error: null,
    tokenUsage: 0,
    costUsd: 0,
    costUnknown: false,
    mode,
    contextTokens: 0,
    maxContextTokens,
    elapsedMs: 0,
    toolCallCount: 0,
    iterationsUsed: 0,
    iterationsLimit: maxIterations,
    ...initialState,
  });

  // Update elapsed time on a 1s interval only while actively processing so idle renders stay quiet
  const [elapsedSec, setElapsedSec] = useState<number>(() =>
    Math.max(0, Math.floor((Date.now() - sessionStartMsRef.current) / 1000)),
  );

  useEffect(() => {
    setElapsedSec(Math.max(0, Math.floor((Date.now() - sessionStartMsRef.current) / 1000)));
    if (!state.isProcessing) return;
    const timer = setInterval(() => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - sessionStartMsRef.current) / 1000)));
    }, 1000);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [state.isProcessing]);

  useEffect(() => {
    return () => {
      if (streamFlushTimerRef.current !== null) {
        clearTimeout(streamFlushTimerRef.current);
        streamFlushTimerRef.current = null;
      }
    };
  }, []);

  const elapsedStr = `${Math.floor(elapsedSec / 60)}m ${elapsedSec % 60}s`;

  const flushStreamBuffer = useCallback(() => {
    if (streamFlushTimerRef.current !== null) {
      clearTimeout(streamFlushTimerRef.current);
      streamFlushTimerRef.current = null;
    }
    const delta = pendingStreamRef.current;
    if (!delta) return;
    pendingStreamRef.current = '';
    setState((s) => ({
      ...s,
      streamingContent: s.streamingContent + delta,
      isStreaming: true,
    }));
  }, []);

  // Controller — stable callbacks that update state
  const addMessage = useCallback<AppController['addMessage']>((message) => {
    setState(s => ({
      ...s,
      messages: [
        ...s.messages,
        {
          ...message,
          agent: message.agent ?? activeAgentRef.current,
          model: message.model ?? activeModelRef.current,
        },
      ],
    }));
  }, []);

  const setAgents = useCallback<AppController['setAgents']>((agents) => {
    setState(s => ({ ...s, agents }));
  }, []);

  const updateAgent = useCallback<AppController['updateAgent']>((name, status) => {
    setState(s => ({
      ...s,
      agents: s.agents.map(a => a.name === name ? { ...a, status } : a)
    }));
  }, []);

  const addToolExecution = useCallback<AppController['addToolExecution']>((tool) => {
    setState(s => ({ ...s, tools: [...s.tools.slice(-19), tool] })); // keep last 20
  }, []);

  const updateTool = useCallback<AppController['updateTool']>((id, status, message) => {
    setState(s => ({
      ...s,
      tools: s.tools.map(t => t.id === id ? { ...t, status, message } : t)
    }));
  }, []);

  const setTodos = useCallback<AppController['setTodos']>((todos) => {
    setState(s => ({ ...s, todos }));
  }, []);

  const appendStream = useCallback<AppController['appendStream']>((chunk) => {
    if (!chunk) return;
    pendingStreamRef.current += chunk;
    if (streamFlushTimerRef.current === null) {
      streamFlushTimerRef.current = setTimeout(flushStreamBuffer, STREAM_FLUSH_INTERVAL_MS);
      streamFlushTimerRef.current.unref?.();
    }
  }, [flushStreamBuffer]);

  const setStreaming = useCallback<AppController['setStreaming']>((streaming) => {
    if (!streaming && streamFlushTimerRef.current !== null) {
      clearTimeout(streamFlushTimerRef.current);
      streamFlushTimerRef.current = null;
    }
    const delta = !streaming ? pendingStreamRef.current : '';
    if (!streaming) {
      pendingStreamRef.current = '';
    }
    setState(s => ({
      ...s,
      ...(delta ? { streamingContent: s.streamingContent + delta } : {}),
      isStreaming: streaming,
    }));
  }, []);

  const clearStream = useCallback<AppController['clearStream']>(() => {
    if (streamFlushTimerRef.current !== null) {
      clearTimeout(streamFlushTimerRef.current);
      streamFlushTimerRef.current = null;
    }
    pendingStreamRef.current = '';
    setState(s => ({ ...s, streamingContent: '', isStreaming: false }));
  }, []);

  const setProcessing = useCallback<AppController['setProcessing']>((processing) => {
    setState(s => ({ ...s, isProcessing: processing }));
  }, []);

  const requestPermission = useCallback<AppController['requestPermission']>((toolName, command) => {
    setState(s => ({ ...s, permissionRequest: { toolName, command } }));
  }, []);

  const clearPermission = useCallback<AppController['clearPermission']>(() => {
    setState(s => ({ ...s, permissionRequest: null }));
  }, []);

  const requestContinueIterations = useCallback<AppController['requestContinueIterations']>((request) => {
    setState(s => ({ ...s, continueRequest: request }));
  }, []);

  const clearContinueRequest = useCallback<AppController['clearContinueRequest']>(() => {
    setState(s => ({ ...s, continueRequest: null }));
  }, []);

  const setError = useCallback<AppController['setError']>((error) => {
    if (streamFlushTimerRef.current !== null) {
      clearTimeout(streamFlushTimerRef.current);
      streamFlushTimerRef.current = null;
    }
    pendingStreamRef.current = '';
    setState(s => ({ ...s, error, isProcessing: false, isStreaming: false }));
  }, []);

  const clearError = useCallback<AppController['clearError']>(() => {
    setState(s => ({ ...s, error: null }));
  }, []);

  const addTokens = useCallback<AppController['addTokens']>((count) => {
    setState(s => ({ ...s, tokenUsage: s.tokenUsage + count }));
  }, []);

  const addCost = useCallback<AppController['addCost']>((usd, known = true) => {
    setState(s => ({
      ...s,
      costUsd: s.costUsd + (typeof usd === 'number' && Number.isFinite(usd) ? usd : 0),
      costUnknown: s.costUnknown || !known || usd === null || usd === undefined,
    }));
  }, []);

  const setMode = useCallback<AppController['setMode']>((nextMode) => {
    setState(s => ({ ...s, mode: nextMode }));
  }, []);

  const setContextMeter = useCallback<AppController['setContextMeter']>((tokens, maxTokens) => {
    setState(s => ({ ...s, contextTokens: tokens, maxContextTokens: maxTokens }));
  }, []);

  const incrementToolCalls = useCallback<AppController['incrementToolCalls']>(() => {
    setState(s => ({ ...s, toolCallCount: s.toolCallCount + 1 }));
  }, []);

  const updateIterationBudget = useCallback<AppController['updateIterationBudget']>((used, limit) => {
    setState(s => ({
      ...s,
      iterationsUsed: used,
      ...(limit !== undefined ? { iterationsLimit: limit } : {}),
    }));
  }, []);

  const setAvailableModels = useCallback<AppController['setAvailableModels']>((nextModels) => {
    setModels(nextModels);
  }, []);

  const updateActiveModel = useCallback<AppController['setActiveModel']>((nextModel) => {
    setActiveModel(nextModel);
  }, []);

  const controller = useMemo<AppController>(() => ({
    addMessage,
    setAgents,
    updateAgent,
    addToolExecution,
    updateTool,
    setTodos,
    appendStream,
    setStreaming,
    clearStream,
    setProcessing,
    requestPermission,
    clearPermission,
    requestContinueIterations,
    clearContinueRequest,
    setError,
    clearError,
    addTokens,
    addCost,
    setMode,
    setContextMeter,
    incrementToolCalls,
    updateIterationBudget,
    setAvailableModels,
    setActiveModel: updateActiveModel,
  }), [
    addMessage,
    setAgents,
    updateAgent,
    addToolExecution,
    updateTool,
    setTodos,
    appendStream,
    setStreaming,
    clearStream,
    setProcessing,
    requestPermission,
    clearPermission,
    requestContinueIterations,
    clearContinueRequest,
    setError,
    clearError,
    addTokens,
    addCost,
    setMode,
    setContextMeter,
    incrementToolCalls,
    updateIterationBudget,
    setAvailableModels,
    updateActiveModel,
  ]);

  const [dialogState, setDialogState] = useState<{ type: 'agents' | 'models' | 'connect_provider' | 'input_api_key', provider?: string } | null>(null);

  useInput((_input, key) => {
    if (key.escape && state.isProcessing && onCancelRun) {
      onCancelRun();
    }
  });

  const handleSubmit = useCallback((prompt: string) => {
    if (state.isProcessing) return;

    // Intercept slash commands
    if (prompt === '/agents') {
      setDialogState({ type: 'agents' });
      return;
    }
    if (prompt === '/models') {
      setDialogState({ type: 'models' });
      return;
    }
    if (prompt === '/connect') {
      setDialogState({ type: 'connect_provider' });
      return;
    }

    // Clear previous stream / error
    setState(s => ({
      ...s,
      streamingContent: '',
      error: null,
      tools: [],
      agents: [],
    }));
    onSubmitPrompt(prompt, controller);
  }, [state.isProcessing, onSubmitPrompt, controller]);

  const handlePermissionResponse = useCallback((response: 'allow' | 'allow_session' | 'deny') => {
    if (state.permissionRequest) {
      onPermissionResponse(response, state.permissionRequest.toolName);
    }
    controller.clearPermission();
  }, [state.permissionRequest, onPermissionResponse, controller]);

  const showSplash = state.messages.length === 0 && !state.isProcessing && !state.isStreaming && !state.error && !dialogState;

  if (showSplash) {
    return (
      <SplashView
        onSubmit={handleSubmit}
        model={activeModel}
        workspaceName={workspaceName}
        activeAgent={selectedAgent}
        onSwitchAgent={() => setSelectedAgentIndex((i) => (i + 1) % AGENTS.length)}
      />
    );
  }

  return (
    <Box flexDirection="column">
      <MessageList
        messages={state.messages}
        activeAgent={selectedAgent}
        activeModel={activeModel}
        useStatic
      />

      <Box flexDirection="column">
        {state.error && (
          <ErrorDisplay
            error={state.error}
            onDismiss={() => controller.clearError()}
          />
        )}

        <StreamingOutput content={state.streamingContent} isStreaming={state.isStreaming} />

        <ToolStatus tools={state.tools} />

            <TodoList todos={state.todos} />

            {state.permissionRequest && (
              <PermissionPrompt
                command={state.permissionRequest.command}
                toolName={state.permissionRequest.toolName}
                onAllowOnce={() => handlePermissionResponse('allow')}
                onAllowSession={() => handlePermissionResponse('allow_session')}
                onDeny={() => handlePermissionResponse('deny')}
              />
            )}

            {state.continueRequest && (
              <ContinuePrompt
                used={state.continueRequest.used}
                limit={state.continueRequest.limit}
                defaultExtension={state.continueRequest.defaultExtension}
                filesChanged={state.continueRequest.filesChanged}
                todos={state.continueRequest.todos}
                lastAction={state.continueRequest.lastAction}
                onRespond={(shouldContinue) => {
                  controller.clearContinueRequest();
                  onContinueResponse?.(shouldContinue);
                }}
              />
            )}
          </Box>

          {dialogState ? (
            <Box flexDirection="row" justifyContent="center" marginY={2}>
              {dialogState.type === 'agents' && (
                <SelectDialog
                  title="Select agent"
                  options={AGENTS.map((a) => ({ label: a, value: a }))}
                  onSelect={(val) => {
                    const idx = AGENTS.indexOf(val);
                    if (idx >= 0) {
                      setSelectedAgentIndex(idx);
                    }
                    setDialogState(null);
                  }}
                  onCancel={() => setDialogState(null)}
                />
              )}
              {dialogState.type === 'models' && (
                <SelectDialog
                  title="Select model"
                  options={[
                    ...(models.length > 0 ? models : [{ label: 'Default (no provider connected)', value: 'default' }]),
                    { label: '➔ Connect another provider (Ctrl+A)', value: '__connect__' }
                  ]}
                  onSelect={(val) => {
                    if (val === '__connect__') {
                      setDialogState({ type: 'connect_provider' });
                    } else if (val === 'default') {
                      setDialogState({ type: 'connect_provider' });
                    } else {
                      setActiveModel(val);
                      onSelectModel?.(val);
                      setDialogState(null);
                    }
                  }}
                  onCancel={() => setDialogState(null)}
                  onConnectProvider={() => setDialogState({ type: 'connect_provider' })}
                />
              )}
              {dialogState.type === 'connect_provider' && (
                <SelectDialog
                  title="Connect a provider"
                  options={[
                    { label: 'Groq (API key)', value: 'groq' },
                    { label: 'Google Gemini (API key)', value: 'gemini' },
                    { label: 'OpenAI (API key)', value: 'openai' },
                    { label: 'Anthropic (API key)', value: 'anthropic' },
                    { label: 'NVIDIA NIM (API key)', value: 'nvidia' },
                    { label: 'Ollama (Local, no key)', value: 'ollama' },
                  ]}
                  onSelect={(val) => {
                    if (val === 'ollama') {
                      setDialogState(null);
                      onSubmitPrompt('/connect ollama', controller);
                    } else {
                      setDialogState({ type: 'input_api_key', provider: val });
                    }
                  }}
                  onCancel={() => setDialogState(null)}
                />
              )}
              {dialogState.type === 'input_api_key' && dialogState.provider && (
                <InputDialog
                  title={`Enter API Key for ${dialogState.provider}`}
                  placeholder="Paste your API key or ${ENV_VAR}..."
                  mask="*"
                  onSubmit={(key) => {
                    setDialogState(null);
                    if (key.trim()) {
                      onSubmitPrompt(`/connect ${dialogState.provider} ${key.trim()}`, controller);
                    }
                  }}
                  onCancel={() => setDialogState(null)}
                />
              )}
            </Box>
          ) : !state.permissionRequest && !state.continueRequest ? (
            <Box marginTop={1} flexShrink={0}>
              <InputPrompt
                onSubmit={handleSubmit}
                isDisabled={state.isProcessing}
                activeAgent={selectedAgent}
                activeModel={activeModel}
                onSwitchAgent={() => setSelectedAgentIndex((i) => (i + 1) % AGENTS.length)}
              />
            </Box>
          ) : null}

          <Box marginTop={1} flexShrink={0}>
            <StatusBar
              tokenUsage={state.tokenUsage}
              costUsd={state.costUsd}
              costUnknown={state.costUnknown}
              mode={state.mode}
              contextTokens={state.contextTokens}
              maxContextTokens={state.maxContextTokens}
              elapsedTime={elapsedStr}
              toolCalls={state.toolCallCount}
              iterationsUsed={state.iterationsUsed}
              iterationsLimit={state.iterationsLimit}
              model={activeModel}
              workspaceName={workspaceName || 'yukt'}
              isProcessing={state.isProcessing}
            />
          </Box>
    </Box>
  );
};
