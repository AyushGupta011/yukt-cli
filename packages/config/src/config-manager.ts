import fs from 'fs-extra';
import path from 'path';
import { YuktConfig, YuktConfigSchema, ProviderConfig, LimitsConfig } from './schema.js';
import { ExecutionMode } from '@yukt/shared';
import { getConfigPath, ensureConfigDirs } from './paths.js';

export class ConfigManager {
  private config: YuktConfig;
  private configDir?: string;

  private constructor(config: YuktConfig, configDir?: string) {
    this.config = config;
    this.configDir = configDir;
  }

  static async create(configDir?: string): Promise<ConfigManager> {
    await ensureConfigDirs(configDir);
    const configPath = getConfigPath(configDir);
    let config: YuktConfig;

    if (await fs.pathExists(configPath)) {
      try {
        const raw = await fs.readJson(configPath);
        config = YuktConfigSchema.parse(raw);
      } catch (_err) {
        config = YuktConfigSchema.parse({});
      }
    } else {
      config = YuktConfigSchema.parse({});
      await fs.writeJson(configPath, config, { spaces: 2 });
    }

    return new ConfigManager(config, configDir);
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
    await this.save();
  }

  async addProvider(config: ProviderConfig): Promise<void> {
    const existingIndex = this.config.providers.findIndex(p => p.id === config.id);
    if (existingIndex >= 0) {
      this.config.providers[existingIndex] = config;
    } else {
      this.config.providers.push(config);
    }
    await this.save();
  }

  async removeProvider(id: string): Promise<void> {
    this.config.providers = this.config.providers.filter(p => p.id !== id);
    await this.save();
  }

  async save(): Promise<void> {
    const configPath = getConfigPath(this.configDir);
    await fs.writeJson(configPath, this.config, { spaces: 2 });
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
