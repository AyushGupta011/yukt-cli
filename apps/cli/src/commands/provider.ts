import {
  ConfigManager,
  FileCredentialStore,
  ProviderConfig,
  ProviderConfigSchema,
  isEnvVarReference,
  resolveSecretValue,
} from '@yukt/config';
import { bootstrap } from '../bootstrap/index.js';

export interface ProviderAddOptions {
  id?: string;
  name?: string;
  type: ProviderConfig['type'];
  baseUrl?: string;
  apiKey?: string;
  apiKeyEnv?: string;
  disabled?: boolean;
  configDir?: string;
}

export interface ProviderSummaryRow {
  id: string;
  name: string;
  type: string;
  baseUrl: string;
  auth: string;
  enabled: boolean;
}

const DEFAULT_ENV_BY_TYPE: Record<ProviderConfig['type'], string | undefined> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  gemini: 'GEMINI_API_KEY',
  groq: 'GROQ_API_KEY',
  nvidia: 'NVIDIA_API_KEY',
  'openai-compatible': undefined,
  ollama: undefined,
};

export async function addProviderConfig(
  options: ProviderAddOptions,
): Promise<{ provider: ProviderConfig; warning?: string; credentialsPath: string }> {
  const id = (options.id || options.type).trim();
  const name = (options.name || id).trim();

  if (options.type === 'openai-compatible' && !options.baseUrl) {
    throw new Error('Provider type "openai-compatible" requires --base-url <url>.');
  }

  const configManager = await ConfigManager.create(options.configDir);
  const credentials = new FileCredentialStore(options.configDir);

  let storedSecretValue: string | undefined;
  let warning: string | undefined;

  if (options.apiKeyEnv) {
    const envName = options.apiKeyEnv.trim().replace(/^\$\{/, '').replace(/\}$/, '');
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(envName)) {
      throw new Error(`Invalid environment variable name: ${options.apiKeyEnv}`);
    }
    storedSecretValue = `\${${envName}}`;
    credentials.set(id, storedSecretValue);
  } else if (options.apiKey !== undefined) {
    const rawKey = options.apiKey.trim();
    if (!rawKey) {
      throw new Error('Provided --api-key cannot be empty.');
    }
    credentials.set(id, rawKey);
    if (!isEnvVarReference(rawKey)) {
      const envHint = DEFAULT_ENV_BY_TYPE[options.type] || `${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`;
      warning = `Warning: API key stored in plaintext at ${credentials.getFilePath()} (mode 0600 on Unix; user-profile ACL fallback on Windows). Prefer env var references like --api-key-env ${envHint} or "\${${envHint}}".`;
    }
  } else {
    const defaultEnv = DEFAULT_ENV_BY_TYPE[options.type];
    if (defaultEnv && !credentials.getRaw(id)) {
      storedSecretValue = `\${${defaultEnv}}`;
      credentials.set(id, storedSecretValue);
    }
  }

  const parsed = ProviderConfigSchema.parse({
    id,
    name,
    type: options.type,
    baseUrl: options.baseUrl,
    enabled: !options.disabled,
  });

  await configManager.addProvider(parsed);

  return {
    provider: parsed,
    warning,
    credentialsPath: credentials.getFilePath(),
  };
}

export async function listConfiguredProviders(configDir?: string): Promise<ProviderSummaryRow[]> {
  const configManager = await ConfigManager.create(configDir);
  const credentials = new FileCredentialStore(configDir);
  const configured = configManager.getProviders();
  const rows: ProviderSummaryRow[] = [];
  const seen = new Set<string>();

  for (const p of configured) {
    seen.add(p.id);
    const rawCred = credentials.getRaw(p.id);
    const envName = DEFAULT_ENV_BY_TYPE[p.type];
    let auth = 'none';
    if (p.type === 'ollama') {
      auth = 'local (no key)';
    } else if (rawCred) {
      auth = isEnvVarReference(rawCred)
        ? `env-ref ${rawCred} (${resolveSecretValue(rawCred) ? 'set' : 'unset'})`
        : 'credentials.json (plaintext)';
    } else if (p.apiKey) {
      auth = isEnvVarReference(p.apiKey)
        ? `env-ref ${p.apiKey} (${resolveSecretValue(p.apiKey) ? 'set' : 'unset'})`
        : 'config.json (plaintext)';
    } else if (envName && process.env[envName]) {
      auth = `env:${envName}`;
    }

    rows.push({
      id: p.id,
      name: p.name,
      type: p.type,
      baseUrl: p.baseUrl || '(default)',
      auth,
      enabled: p.enabled,
    });
  }

  for (const [type, envVar] of Object.entries(DEFAULT_ENV_BY_TYPE)) {
    if (!envVar || seen.has(type)) continue;
    const rawCred = credentials.getRaw(type);
    if (process.env[envVar] || rawCred) {
      rows.push({
        id: type,
        name: type,
        type,
        baseUrl: '(default)',
        auth: process.env[envVar]
          ? `env:${envVar}`
          : rawCred && isEnvVarReference(rawCred)
            ? `env-ref ${rawCred}`
            : 'credentials.json (plaintext)',
        enabled: true,
      });
    }
  }

  return rows;
}

export async function removeProviderConfig(
  id: string,
  configDir?: string,
): Promise<{ removedConfig: boolean; removedCredential: boolean }> {
  const configManager = await ConfigManager.create(configDir);
  const credentials = new FileCredentialStore(configDir);
  const hadConfig = configManager.getProviders().some((p) => p.id === id);
  const hadCred = credentials.getRaw(id) !== undefined;
  if (hadConfig) {
    await configManager.removeProvider(id);
  }
  if (hadCred) {
    credentials.delete(id);
  }
  return { removedConfig: hadConfig, removedCredential: hadCred };
}

export async function runProviderAddCommand(options: ProviderAddOptions & { json?: boolean }): Promise<void> {
  const res = await addProviderConfig(options);
  if (options.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.log(`Added provider "${res.provider.id}" (${res.provider.type})${res.provider.baseUrl ? ` -> ${res.provider.baseUrl}` : ''}`);
  if (res.warning) {
    console.warn(res.warning);
  }
}

export async function runProviderListCommand(options: { json?: boolean; configDir?: string }): Promise<void> {
  const rows = await listConfiguredProviders(options.configDir);
  if (options.json) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  if (rows.length === 0) {
    console.log('No providers configured. Set an env var (e.g. GROQ_API_KEY) or run `yukt provider add`.');
    return;
  }
  console.log('ID               TYPE                ENABLED  AUTH                              BASE URL');
  for (const r of rows) {
    console.log(
      `${r.id.padEnd(16)} ${r.type.padEnd(19)} ${String(r.enabled).padEnd(8)} ${r.auth.padEnd(33)} ${r.baseUrl}`,
    );
  }
}

export async function runProviderRemoveCommand(
  id: string,
  options: { json?: boolean; configDir?: string },
): Promise<void> {
  const res = await removeProviderConfig(id, options.configDir);
  if (options.json) {
    console.log(JSON.stringify({ id, ...res }, null, 2));
    return;
  }
  if (!res.removedConfig && !res.removedCredential) {
    console.log(`Provider "${id}" was not configured.`);
    process.exitCode = 1;
    return;
  }
  console.log(`Removed provider "${id}".`);
}

export async function runProviderTestCommand(
  id?: string,
  options?: { json?: boolean; configDir?: string },
): Promise<void> {
  const app = await bootstrap({ configDir: options?.configDir, json: options?.json });
  try {
    const allProviders = app.providerRegistry.list();
    const targets = id ? allProviders.filter((p) => p.id === id) : allProviders;
    if (id && targets.length === 0) {
      if (options?.json) {
        console.log(JSON.stringify({ error: `Provider "${id}" not found or missing credentials`, results: [] }, null, 2));
      } else {
        console.error(`Provider "${id}" is not registered or missing API key/config.`);
      }
      process.exitCode = 1;
      return;
    }

    const results = await Promise.all(
      targets.map(async (p) => {
        const start = Date.now();
        try {
          const available = await p.isAvailable();
          const models = available ? await p.listModels() : [];
          return {
            id: p.id,
            name: p.name,
            available,
            models: models.length,
            latencyMs: Date.now() - start,
          };
        } catch (err: unknown) {
          return {
            id: p.id,
            name: p.name,
            available: false,
            models: 0,
            latencyMs: Date.now() - start,
            error: app.safetyLayer.validateOutput(err instanceof Error ? err.message : String(err)),
          };
        }
      }),
    );

    if (options?.json) {
      console.log(JSON.stringify(results, null, 2));
    } else if (results.length === 0) {
      console.log('No providers initialized. Add one with `yukt provider add`.');
    } else {
      for (const r of results) {
        console.log(
          `${r.available ? '✓' : '✗'} ${r.id.padEnd(18)} models=${String(r.models).padEnd(4)} latency=${r.latencyMs}ms${r.error ? ` error=${r.error}` : ''}`,
        );
      }
    }

    if (results.length === 0 || results.some((r) => !r.available)) {
      process.exitCode = 1;
    }
  } finally {
    app.db?.close();
  }
}
