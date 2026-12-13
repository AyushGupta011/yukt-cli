import { z } from 'zod';

export const CURRENT_CONFIG_VERSION = 1;

export const LimitsSchema = z.object({
  maxToolCalls: z.number().int().positive().default(100),
  maxAgentIterations: z.number().int().positive().optional(),
  maxRuntimeSeconds: z.number().int().positive().default(1800),
  maxFilesChanged: z.number().int().positive().default(50),
  maxCommandRuntimeMs: z.number().int().positive().default(60000),
  maxNetworkRequests: z.number().int().positive().default(50),
  maxTokens: z.number().int().positive().optional(),
  maxCostUsd: z.number().positive().optional(),
});

export const ContextConfigSchema = z.object({
  maxTokens: z.number().int().positive().default(50000),
  compactThresholdRatio: z.number().min(0.1).max(0.99).default(0.8),
  keepRecentMessages: z.number().int().min(1).default(6),
  summaryModel: z.string().optional(),
});

export const PermissionsConfigSchema = z.object({
  default: z.enum(['ask', 'allow', 'deny']).default('ask'),
  allowedCommands: z.array(z.string()).default([]),
  deniedCommands: z.array(z.string()).default([]),
});

export const ProviderConfigSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(['ollama', 'groq', 'nvidia', 'openai', 'anthropic', 'gemini', 'openai-compatible']),
  baseUrl: z.string().url().optional(),
  apiKey: z.string().optional(),
  enabled: z.boolean().default(true),
});

export const ModelPricingEntrySchema = z.object({
  inputPer1M: z.number().nonnegative(),
  outputPer1M: z.number().nonnegative(),
});

export const YuktConfigSchema = z.object({
  configVersion: z.number().int().positive().optional(),
  defaultModel: z.string().optional(),
  mode: z.enum(['ask', 'edit', 'auto']).default('edit'),
  limits: LimitsSchema.prefault({}),
  context: ContextConfigSchema.prefault({}),
  permissions: PermissionsConfigSchema.prefault({}),
  providers: z.array(ProviderConfigSchema).default([]),
  pricing: z.record(z.string(), ModelPricingEntrySchema).default({}),
  mcp: z.object({
    servers: z.array(
      z.object({
        name: z.string(),
        command: z.string(),
        args: z.array(z.string()).default([]),
        env: z.record(z.string(), z.string()).default({}),
        enabled: z.boolean().default(true),
      })
    ).default([]),
  }).prefault({}),
});

export type YuktConfig = z.infer<typeof YuktConfigSchema>;
export type LimitsConfig = z.infer<typeof LimitsSchema>;
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;
export type ModelPricingEntry = z.infer<typeof ModelPricingEntrySchema>;
