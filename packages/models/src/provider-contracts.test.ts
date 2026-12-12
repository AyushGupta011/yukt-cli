import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AnthropicProvider,
  GeminiProvider,
  GenericOpenAIProvider,
  ModelRegistry,
  ModelRouter,
  NvidiaProvider,
  OpenAIProvider,
  ProviderRegistry,
  type StreamEvent,
} from './index.js';
import type { Message } from '@yukt/shared';

function makeSseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const MULTI_TOOL_CONVERSATION: Message[] = [
  { role: 'system', content: 'You are concise.' },
  { role: 'user', content: 'Read a.ts and b.ts' },
  {
    role: 'assistant',
    content: 'Reading both files.',
    toolCalls: [
      { id: 'call_a', name: 'read_file', arguments: { path: 'a.ts' } },
      { id: 'call_b', name: 'read_file', arguments: { path: 'b.ts' } },
    ],
  },
  { role: 'tool', toolCallId: 'call_a', content: 'contents of a.ts' },
  { role: 'tool', toolCallId: 'call_b', content: 'contents of b.ts' },
];

describe('Provider HTTP fixture contract tests (HIGH-03 & HIGH-08)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('GeminiProvider', () => {
    it('sends API key via x-goog-api-key header (never URL), passes object args cleanly, and uses function name in functionResponse', async () => {
      let capturedUrl = '';
      let capturedHeaders: Record<string, string> = {};
      let capturedBody: Record<string, unknown> = {};

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          capturedUrl = String(input);
          capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
          capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          return makeJsonResponse({
            candidates: [
              {
                content: {
                  parts: [
                    { text: 'Checked ' },
                    { functionCall: { name: 'edit_file', args: { path: 'a.ts', ok: true } } },
                  ],
                },
                finishReason: 'STOP',
              },
            ],
            usageMetadata: {
              promptTokenCount: 14,
              candidatesTokenCount: 6,
              totalTokenCount: 20,
            },
          });
        }),
      );

      const gemini = new GeminiProvider('AIza-test-secret-key');
      const res = await gemini.generate({
        model: 'gemini-3.5-flash',
        messages: MULTI_TOOL_CONVERSATION,
        tools: [
          {
            name: 'read_file',
            description: 'Read a file',
            parameters: { type: 'object', properties: { path: { type: 'string' } } },
          },
        ],
      });

      expect(capturedUrl).not.toContain('AIza-test-secret-key');
      expect(capturedUrl).not.toContain('key=');
      expect(capturedHeaders['x-goog-api-key']).toBe('AIza-test-secret-key');

      const contents = capturedBody.contents as Array<{
        role: string;
        parts: Array<Record<string, unknown>>;
      }>;
      const modelTurn = contents.find((c) => c.role === 'model');
      expect(modelTurn?.parts[1]).toEqual({
        functionCall: { name: 'read_file', args: { path: 'a.ts' } },
      });

      const functionTurns = contents.filter((c) => c.role === 'function' || c.parts.some((p) => 'functionResponse' in p));
      const fnResponses = functionTurns.flatMap((c) => c.parts.map((p) => p.functionResponse as { name: string }));
      expect(fnResponses).toHaveLength(2);
      expect(fnResponses[0]?.name).toBe('read_file');
      expect(fnResponses[1]?.name).toBe('read_file');

      expect(res.content).toBe('Checked ');
      expect(res.toolCalls).toHaveLength(1);
      expect(res.toolCalls[0]).toMatchObject({
        name: 'edit_file',
        arguments: { path: 'a.ts', ok: true },
      });
      expect(res.usage).toEqual({ inputTokens: 14, outputTokens: 6, totalTokens: 20 });
    });

    it('streams SSE fixture without key in URL and emits content, tool_call_start, usage, and done', async () => {
      let capturedUrl = '';
      let capturedHeaders: Record<string, string> = {};

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          capturedUrl = String(input);
          capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
          return makeSseResponse([
            'data: {"candidates":[{"content":{"parts":[{"text":"Hello "}]}}]}\n\n',
            'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"read_file","args":{"path":"x.ts"}}}]}}],"usageMetadata":{"promptTokenCount":8,"candidatesTokenCount":4,"totalTokenCount":12}}\n\n',
          ]);
        }),
      );

      const gemini = new GeminiProvider('AIza-stream-secret');
      const events: StreamEvent[] = [];
      for await (const ev of gemini.stream({
        model: 'gemini-3.5-flash',
        messages: [{ role: 'user', content: 'hi' }],
      })) {
        events.push(ev);
      }

      expect(capturedUrl).toContain('alt=sse');
      expect(capturedUrl).not.toContain('AIza-stream-secret');
      expect(capturedHeaders['x-goog-api-key']).toBe('AIza-stream-secret');
      expect(events.some((e) => e.type === 'content' && e.content === 'Hello ')).toBe(true);
      expect(events.some((e) => e.type === 'tool_call_start' && e.toolCall?.name === 'read_file')).toBe(true);
      expect(events[events.length - 1]?.type).toBe('done');
    });
  });

  describe('AnthropicProvider', () => {
    it('groups consecutive tool_result blocks into one user message and uses valid content blocks', async () => {
      let capturedBody: Record<string, unknown> = {};

      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          return makeJsonResponse({
            content: [
              { type: 'text', text: 'Done reading.' },
              { type: 'tool_use', id: 'toolu_99', name: 'edit_file', input: { path: 'a.ts' } },
            ],
            stop_reason: 'tool_use',
            usage: { input_tokens: 21, output_tokens: 9 },
          });
        }),
      );

      const anthropic = new AnthropicProvider('sk-ant-test-key');
      const res = await anthropic.generate({
        model: 'claude-3-5-sonnet-20241022',
        messages: MULTI_TOOL_CONVERSATION,
      });

      expect(capturedBody.system).toContain('You are concise.');
      const sentMsgs = capturedBody.messages as Array<{ role: string; content: unknown }>;
      // Should be: user ("Read a.ts and b.ts"), assistant (text + 2 tool_use), ONE user (2 tool_result blocks)
      expect(sentMsgs).toHaveLength(3);
      expect(sentMsgs[0]).toEqual({ role: 'user', content: 'Read a.ts and b.ts' });
      expect(sentMsgs[1]?.role).toBe('assistant');
      expect(sentMsgs[2]).toEqual({
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'call_a', content: 'contents of a.ts' },
          { type: 'tool_result', tool_use_id: 'call_b', content: 'contents of b.ts' },
        ],
      });

      expect(res.content).toBe('Done reading.');
      expect(res.toolCalls).toEqual([
        { id: 'toolu_99', name: 'edit_file', arguments: { path: 'a.ts' } },
      ]);
      expect(res.finishReason).toBe('tool_calls');
    });

    it('parses Anthropic SSE stream fixture with interleaved/split input_json_delta and usage', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          makeSseResponse([
            'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10}}}\n\n',
            'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
            'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Working"}}\n\n',
            'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"read_file","input":{}}}\n\n',
            'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\""}}\n\n',
            'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"a.ts\\"}"}}\n\n',
            'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":7}}\n\n',
            'event: message_stop\ndata: {"type":"message_stop"}\n\n',
          ]),
        ),
      );

      const anthropic = new AnthropicProvider('sk-ant-test-key');
      const events: StreamEvent[] = [];
      for await (const ev of anthropic.stream({
        model: 'claude-3-5-sonnet-20241022',
        messages: [{ role: 'user', content: 'hi' }],
      })) {
        events.push(ev);
      }

      expect(events).toContainEqual({ type: 'content', content: 'Working' });
      expect(events).toContainEqual({
        type: 'tool_call_start',
        toolCall: { id: 'toolu_1', index: 1, name: 'read_file', arguments: {} },
      });
      const jsonChunks = events
        .filter((e) => e.type === 'tool_call_delta')
        .map((e) => e.toolCall?.arguments)
        .join('');
      expect(jsonChunks).toBe('{"path":"a.ts"}');
      expect(events[events.length - 1]?.type).toBe('done');
    });
  });

  describe('OpenAI / OpenAI-Compatible fixture contract & listModels capability flattening', () => {
    it('maps OpenAI request and parses SSE tool_call deltas with id/index', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          makeSseResponse([
            'data: {"choices":[{"delta":{"content":"Hi "}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_oai_1","function":{"name":"read_file","arguments":"{\\"path\\":"}}]}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"z.ts\\"}"}}]}}]}\n\n',
            'data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":5,"total_tokens":16}}\n\n',
            'data: [DONE]\n\n',
          ]),
        ),
      );

      const openai = new OpenAIProvider('sk-test-oai');
      const events: StreamEvent[] = [];
      for await (const ev of openai.stream({
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: 'read z.ts' }],
      })) {
        events.push(ev);
      }

      expect(events.some((e) => e.type === 'content' && e.content === 'Hi ')).toBe(true);
      expect(events.some((e) => e.type === 'tool_call_start' && e.toolCall?.id === 'call_oai_1')).toBe(true);
      const args = events
        .filter((e) => e.type === 'tool_call_delta')
        .map((e) => e.toolCall?.arguments)
        .join('');
      expect(args).toBe('{"path":"z.ts"}');
      expect(events[events.length - 1]?.type).toBe('done');
    });

    it('flattens capabilities in listModels for GeminiProvider, NvidiaProvider, and GenericOpenAIProvider so ModelRouter accepts them (HIGH-08)', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes('nvidia')) {
            return makeJsonResponse({ data: [{ id: 'meta/llama-3.1-70b-instruct' }] });
          }
          return makeJsonResponse({ data: [{ id: 'custom-coder-v1' }] });
        }),
      );

      const gemini = new GeminiProvider('AIza-test');
      const nvidia = new NvidiaProvider('nvapi-test');
      const custom = new GenericOpenAIProvider('custom', 'Custom', 'http://localhost:9999/v1', 'key');

      const providerReg = new ProviderRegistry();
      providerReg.register(gemini);
      providerReg.register(nvidia);
      providerReg.register(custom);

      const modelReg = new ModelRegistry();
      await modelReg.refreshFromProviders(providerReg);
      const router = new ModelRouter(modelReg, providerReg);

      const gemRouted = await router.route({
        taskComplexity: 'moderate',
        requiresTools: true,
        requiresStreaming: true,
        requiresVision: false,
        preferredProvider: 'gemini',
        freeMode: false,
      });
      expect(gemRouted.provider.id).toBe('gemini');

      const nvRouted = await router.route({
        taskComplexity: 'moderate',
        requiresTools: true,
        requiresStreaming: true,
        requiresVision: false,
        preferredProvider: 'nvidia',
        freeMode: false,
      });
      expect(nvRouted.model.id).toBe('meta/llama-3.1-70b-instruct');

      const customRouted = await router.route({
        taskComplexity: 'moderate',
        requiresTools: true,
        requiresStreaming: true,
        requiresVision: false,
        preferredProvider: 'custom',
        freeMode: false,
      });
      expect(customRouted.model.id).toBe('custom-coder-v1');
    });
  });
});
