import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';
import { ToolResult } from '@yukt/shared';
import { scrubEnv } from '../env-scrubber.js';
import { Tool, ToolContext } from '../types.js';

export interface McpServerConfig {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  enabled: boolean;
}

interface McpRemoteTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

interface ConnectedServer {
  config: McpServerConfig;
  client: Client;
  transport: StdioClientTransport;
  tools: Tool[];
}

function sanitizeIdentifier(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function formatMcpContent(result: { content?: unknown; isError?: unknown }): string {
  if (!Array.isArray(result.content)) {
    return typeof result.content === 'string'
      ? result.content
      : JSON.stringify(result.content ?? '');
  }
  const parts: string[] = [];
  for (const item of result.content) {
    if (!item || typeof item !== 'object') {
      parts.push(String(item));
      continue;
    }
    const block = item as Record<string, unknown>;
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    } else if (block.type === 'resource' && block.resource && typeof block.resource === 'object') {
      const res = block.resource as Record<string, unknown>;
      parts.push(typeof res.text === 'string' ? res.text : JSON.stringify(res));
    } else {
      parts.push(JSON.stringify(block));
    }
  }
  return parts.join('\n');
}

/**
 * Builds a dynamic Zod schema from a JSON Schema object so MCP tools validate
 * required fields cleanly while still accepting provider-supplied parameters.
 */
function buildInputZodSchema(jsonSchema?: Record<string, unknown>): z.ZodType {
  if (!jsonSchema || jsonSchema.type !== 'object') {
    return z.record(z.string(), z.unknown());
  }
  const properties = (jsonSchema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = new Set(
    Array.isArray(jsonSchema.required) ? (jsonSchema.required as string[]) : [],
  );
  const shape: Record<string, z.ZodType> = {};
  for (const [key, prop] of Object.entries(properties)) {
    let field: z.ZodType;
    switch (prop?.type) {
      case 'string':
        field = z.string();
        break;
      case 'number':
      case 'integer':
        field = z.number();
        break;
      case 'boolean':
        field = z.boolean();
        break;
      case 'array':
        field = z.array(z.unknown());
        break;
      case 'object':
        field = z.record(z.string(), z.unknown());
        break;
      default:
        field = z.unknown();
        break;
    }
    if (typeof prop?.description === 'string') {
      field = field.describe(prop.description);
    }
    shape[key] = required.has(key) ? field : field.optional();
  }
  return z.object(shape).passthrough();
}

export class McpClientManager {
  private servers: ConnectedServer[] = [];

  async connectServer(
    serverConfig: McpServerConfig,
    options?: { timeoutMs?: number },
  ): Promise<Tool[]> {
    const timeoutMs = options?.timeoutMs ?? 15000;
    const scrubbedBase = scrubEnv(process.env);
    const mergedEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(scrubbedBase)) {
      if (v !== undefined) mergedEnv[k] = v;
    }
    for (const [k, v] of Object.entries(serverConfig.env ?? {})) {
      mergedEnv[k] = v;
    }

    const transport = new StdioClientTransport({
      command: serverConfig.command,
      args: serverConfig.args ?? [],
      env: mergedEnv,
      stderr: 'pipe',
    });

    const client = new Client(
      { name: 'yukt-cli', version: '0.1.0' },
      { capabilities: {} },
    );

    try {
      await withTimeout(client.connect(transport), timeoutMs, `MCP connect (${serverConfig.name})`);
      const listed = await withTimeout(
        client.listTools(),
        timeoutMs,
        `MCP listTools (${serverConfig.name})`,
      );
      const remoteTools = (listed.tools ?? []) as McpRemoteTool[];

      const wrappedTools: Tool[] = remoteTools.map((rt) =>
        this.createToolAdapter(serverConfig.name, client, rt),
      );

      this.servers.push({
        config: serverConfig,
        client,
        transport,
        tools: wrappedTools,
      });

      return wrappedTools;
    } catch (err) {
      await transport.close().catch(() => {});
      throw err;
    }
  }

  async connectAll(
    configs: McpServerConfig[],
    options?: {
      timeoutMs?: number;
      onError?: (serverName: string, error: Error) => void;
    },
  ): Promise<Tool[]> {
    const allTools: Tool[] = [];
    for (const cfg of configs) {
      if (!cfg.enabled) continue;
      try {
        const tools = await this.connectServer(cfg, options);
        allTools.push(...tools);
      } catch (err: unknown) {
        const error = err instanceof Error ? err : new Error(String(err));
        options?.onError?.(cfg.name, error);
      }
    }
    return allTools;
  }

  getTools(): Tool[] {
    return this.servers.flatMap((s) => s.tools);
  }

  getConnectedServers(): string[] {
    return this.servers.map((s) => s.config.name);
  }

  async closeAll(): Promise<void> {
    const closing = this.servers.splice(0).map(async (entry) => {
      await entry.client.close().catch(() => {});
      await entry.transport.close().catch(() => {});
    });
    await Promise.all(closing);
  }

  private createToolAdapter(serverName: string, client: Client, remote: McpRemoteTool): Tool {
    const safeServer = sanitizeIdentifier(serverName);
    const safeTool = sanitizeIdentifier(remote.name);
    const fullName = `mcp__${safeServer}__${safeTool}`;
    const callTimeoutMs = 30000;

    return {
      name: fullName,
      description: remote.description
        ? `[MCP:${serverName}] ${remote.description}`
        : `MCP tool ${remote.name} from server ${serverName}`,
      inputSchema: buildInputZodSchema(remote.inputSchema),
      jsonSchemaOverride: remote.inputSchema,
      policy: {
        riskLevel: 'medium',
        requiresApproval: true,
        filesystemAccess: true,
        networkAccess: true,
        destructive: true,
        timeoutMs: callTimeoutMs,
        maxOutputBytes: 256 * 1024,
      },
      async execute(input: unknown, context: ToolContext): Promise<ToolResult> {
        const startTime = Date.now();
        if (context.signal?.aborted) {
          return {
            success: false,
            output: '',
            error: `MCP tool ${fullName} aborted before execution.`,
            durationMs: 0,
          };
        }

        try {
          const args =
            input && typeof input === 'object' && !Array.isArray(input)
              ? (input as Record<string, unknown>)
              : {};

          const abortPromise = context.signal
            ? new Promise<never>((_resolve, reject) => {
                context.signal!.addEventListener(
                  'abort',
                  () => reject(new Error(`MCP tool ${fullName} aborted.`)),
                  { once: true },
                );
              })
            : undefined;

          const callPromise = withTimeout(
            client.callTool({ name: remote.name, arguments: args }),
            callTimeoutMs,
            `MCP tool ${fullName}`,
          );

          const res = (abortPromise
            ? await Promise.race([callPromise, abortPromise])
            : await callPromise) as { content?: unknown; isError?: boolean };

          const text = formatMcpContent(res);
          const isError = Boolean(res.isError);
          return {
            success: !isError,
            output: isError ? '' : text,
            error: isError ? text || `MCP tool ${remote.name} reported an error.` : undefined,
            durationMs: Date.now() - startTime,
            metadata: {
              untrusted: true,
              source: `mcp:${serverName}`,
              mcpServer: serverName,
              mcpTool: remote.name,
            },
          };
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            success: false,
            output: '',
            error: `MCP tool ${fullName} failed: ${msg}`,
            durationMs: Date.now() - startTime,
          };
        }
      },
    };
  }
}
