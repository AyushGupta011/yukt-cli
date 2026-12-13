import React, { useState, useCallback, useEffect, useRef } from 'react';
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
  startTime = new Date(),
  maxContextTokens = 50000,
  maxIterations,
  availableModels = [],
}) => {
  const [activeModel, setActiveModel] = useState<string>(model);
  const [models, setModels] = useState<{ label: string; value: string }[]>(availableModels);
  const [selectedAgentIndex, setSelectedAgentIndex] = useState(0);
  const selectedAgent = AGENTS[selectedAgentIndex] ?? 'code native';
  const activeAgentRef = useRef(selectedAgent);
  const activeModelRef = useRef(activeModel);
  activeAgentRef.current = selectedAgent;
  activeModelRef.current = activeModel;

  useEffect(() => {
    setModels(availableModels);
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

  // Derived elapsed time
  const elapsedMs = Date.now() - startTime.getTime();
  const elapsedSec = Math.floor(elapsedMs / 1000);
  const elapsedStr = `${Math.floor(elapsedSec / 60)}m ${elapsedSec % 60}s`;

  // Controller — stable callbacks that update state
  const controller: AppController = {
    addMessage: useCallback((message) => {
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
    }, []),

    setAgents: useCallback((agents) => {
      setState(s => ({ ...s, agents }));
    }, []),

    updateAgent: useCallback((name, status) => {
      setState(s => ({
        ...s,
        agents: s.agents.map(a => a.name === name ? { ...a, status } : a)
      }));
    }, []),

    addToolExecution: useCallback((tool) => {
      setState(s => ({ ...s, tools: [...s.tools.slice(-19), tool] })); // keep last 20
    }, []),

    updateTool: useCallback((id, status, message) => {
      setState(s => ({
        ...s,
        tools: s.tools.map(t => t.id === id ? { ...t, status, message } : t)
      }));
    }, []),

    setTodos: useCallback((todos) => {
      setState(s => ({ ...s, todos }));
    }, []),

    appendStream: useCallback((chunk) => {
      setState(s => ({
        ...s,
        streamingContent: s.streamingContent + chunk,
        isStreaming: true
      }));
    }, []),

    setStreaming: useCallback((streaming) => {
      setState(s => ({ ...s, isStreaming: streaming }));
    }, []),

    clearStream: useCallback(() => {
      setState(s => ({ ...s, streamingContent: '', isStreaming: false }));
    }, []),

    setProcessing: useCallback((processing) => {
      setState(s => ({ ...s, isProcessing: processing }));
    }, []),

    requestPermission: useCallback((toolName, command) => {
      setState(s => ({ ...s, permissionRequest: { toolName, command } }));
    }, []),

    clearPermission: useCallback(() => {
      setState(s => ({ ...s, permissionRequest: null }));
    }, []),

    requestContinueIterations: useCallback((request) => {
      setState(s => ({ ...s, continueRequest: request }));
    }, []),

    clearContinueRequest: useCallback(() => {
      setState(s => ({ ...s, continueRequest: null }));
    }, []),

    setError: useCallback((error) => {
      setState(s => ({ ...s, error, isProcessing: false, isStreaming: false }));
    }, []),

    clearError: useCallback(() => {
      setState(s => ({ ...s, error: null }));
    }, []),

    addTokens: useCallback((count) => {
      setState(s => ({ ...s, tokenUsage: s.tokenUsage + count }));
    }, []),

    addCost: useCallback((usd, known = true) => {
      setState(s => ({
        ...s,
        costUsd: s.costUsd + (typeof usd === 'number' && Number.isFinite(usd) ? usd : 0),
        costUnknown: s.costUnknown || !known || usd === null || usd === undefined,
      }));
    }, []),

    setMode: useCallback((nextMode) => {
      setState(s => ({ ...s, mode: nextMode }));
    }, []),

    setContextMeter: useCallback((tokens, maxTokens) => {
      setState(s => ({ ...s, contextTokens: tokens, maxContextTokens: maxTokens }));
    }, []),

    incrementToolCalls: useCallback(() => {
      setState(s => ({ ...s, toolCallCount: s.toolCallCount + 1 }));
    }, []),

    updateIterationBudget: useCallback((used, limit) => {
      setState(s => ({
        ...s,
        iterationsUsed: used,
        ...(limit !== undefined ? { iterationsLimit: limit } : {}),
      }));
    }, []),

    setAvailableModels: useCallback((nextModels) => {
      setModels(nextModels);
    }, []),

    setActiveModel: useCallback((nextModel) => {
      setActiveModel(nextModel);
    }, []),
  };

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

  return (
    <Box flexDirection="column" height="100%">
      {showSplash ? (
        <SplashView
          onSubmit={handleSubmit}
          model={activeModel}
          workspaceName={workspaceName}
          activeAgent={selectedAgent}
          onSwitchAgent={() => setSelectedAgentIndex((i) => (i + 1) % AGENTS.length)}
        />
      ) : (
        <>
          <Box flexDirection="column" flexGrow={1} overflowY="hidden">
            {state.error && (
              <ErrorDisplay
                error={state.error}
                onDismiss={() => controller.clearError()}
              />
            )}
            {/* {state.agents.length > 0 && <AgentPipeline agents={state.agents} />} */}
            <MessageList 
              messages={state.messages} 
              activeAgent={selectedAgent}
              activeModel={activeModel}
            />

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
        </>
      )}
    </Box>
  );
};
