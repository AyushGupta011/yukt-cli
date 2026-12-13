import fs from 'fs-extra';
import path from 'path';
import {
  CURRENT_CONFIG_VERSION,
  YuktConfig,
  YuktConfigSchema,
  ProviderConfig,
  LimitsConfig,
} from './schema.js';
import { ExecutionMode } from '@yukt/shared';
import { getConfigPath, ensureConfigDirs } from './paths.js';

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

export class ConfigManager {
  private config: YuktConfig;
  private rawData: Record<string, unknown>;
  private configDir?: string;

  private constructor(config: YuktConfig, rawData: Record<string, unknown>, configDir?: string) {
    this.config = config;
    this.rawData = rawData;
    this.configDir = configDir;
  }

  static async create(
    configDir?: string,
    options?: { onNotice?: (message: string) => void },
  ): Promise<ConfigManager> {
    await ensureConfigDirs(configDir);
    const configPath = getConfigPath(configDir);
    let config: YuktConfig;
    let rawData: Record<string, unknown>;

    if (await fs.pathExists(configPath)) {
      try {
        const raw = await fs.readJson(configPath);
        if (isPlainRecord(raw)) {
          rawData = { ...raw };
          const rawLimits = rawData.limits;
          if (
            rawData.configVersion === undefined &&
            isPlainRecord(rawLimits) &&
            rawLimits.maxAgentIterations === 3
          ) {
            const backupPath = `${configPath}.bak`;
            await fs.copy(configPath, backupPath, { overwrite: true });
            const nextLimits = { ...rawLimits };
            delete nextLimits.maxAgentIterations;
            if (Object.keys(nextLimits).length === 0) {
              delete rawData.limits;
            } else {
              rawData.limits = nextLimits;
            }
            rawData.configVersion = CURRENT_CONFIG_VERSION;
            await fs.writeJson(configPath, rawData, { spaces: 2 });
            const notice = `[yukt] Migrated legacy config (${configPath}): dropped old default limits.maxAgentIterations=3 (backup saved at ${backupPath}).`;
            if (options?.onNotice) {
              options.onNotice(notice);
            } else {
              console.error(notice);
            }
          }
        } else {
          rawData = { configVersion: CURRENT_CONFIG_VERSION };
        }
        config = YuktConfigSchema.parse(rawData);
      } catch (_err) {
        rawData = { configVersion: CURRENT_CONFIG_VERSION };
        config = YuktConfigSchema.parse(rawData);
      }
    } else {
      rawData = { configVersion: CURRENT_CONFIG_VERSION };
      config = YuktConfigSchema.parse(rawData);
      await fs.writeJson(configPath, rawData, { spaces: 2 });
    }

    return new ConfigManager(config, rawData, configDir);
  }

  getConfig(): YuktConfig {
    return this.config;
  }

  getProvider(id: string): ProviderConfig | undefined {
    return this.config.providers.find(p => p.id === id);
  }

  getProviders(): ProviderConfig[] {
    return this.config.providers;
  }

  getDefaultModel(): string | undefined {
    return this.config.defaultModel;
  }

  getMode(): ExecutionMode {
    return this.config.mode as ExecutionMode;
  }

  getLimits(): LimitsConfig {
    return this.config.limits;
  }

  async setDefaultModel(model: string): Promise<void> {
    this.config.defaultModel = model;
    this.rawData.defaultModel = model;
    await this.save();
  }

  async addProvider(config: ProviderConfig): Promise<void> {
    const existingIndex = this.config.providers.findIndex(p => p.id === config.id);
    if (existingIndex >= 0) {
      this.config.providers[existingIndex] = config;
    } else {
      this.config.providers.push(config);
    }
    this.rawData.providers = this.config.providers;
    await this.save();
  }

  async removeProvider(id: string): Promise<void> {
    this.config.providers = this.config.providers.filter(p => p.id !== id);
    this.rawData.providers = this.config.providers;
    await this.save();
  }

  async save(): Promise<void> {
    const configPath = getConfigPath(this.configDir);
    if (this.rawData.configVersion === undefined) {
      this.rawData.configVersion = CURRENT_CONFIG_VERSION;
    }
    await fs.writeJson(configPath, this.rawData, { spaces: 2 });
  }

  async loadProjectConfig(projectDir: string, options?: { trusted?: boolean }): Promise<YuktConfig> {
    if (!options?.trusted) {
      return this.config;
    }
    const projectConfigPath = path.join(projectDir, '.yukt', 'config.json');
    if (await fs.pathExists(projectConfigPath)) {
      try {
        const raw = await fs.readJson(projectConfigPath);
        const projectConfig = YuktConfigSchema.parse(raw);
        // Project config must never raise or lower user-level maxAgentIterations
        return {
          ...this.config,
          ...projectConfig,
          limits: {
            ...this.config.limits,
            ...projectConfig.limits,
            ...(this.config.limits.maxAgentIterations !== undefined
              ? { maxAgentIterations: this.config.limits.maxAgentIterations }
              : { maxAgentIterations: undefined }),
          },
          context: { ...this.config.context, ...projectConfig.context },
          permissions: { ...this.config.permissions, ...projectConfig.permissions },
          pricing: { ...this.config.pricing, ...projectConfig.pricing },
          mcp: { ...this.config.mcp, ...projectConfig.mcp }
        };
      } catch (_err) {
        return this.config;
      }
    }
    return this.config;
  }
}
