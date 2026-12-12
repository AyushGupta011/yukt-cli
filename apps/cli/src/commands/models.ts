import { resolveModelPricing } from '@yukt/config';
import { bootstrap } from '../bootstrap/index.js';

export interface ModelsCommandOptions {
  provider?: string;
  free?: boolean;
  json?: boolean;
  configDir?: string;
}

export async function runModelsCommand(options: ModelsCommandOptions): Promise<void> {
  const app = await bootstrap({
    provider: options.provider,
    free: options.free,
    configDir: options.configDir,
    json: options.json,
  });

  try {
    const customPricing = app.configManager.getConfig().pricing;
    let models = app.modelRegistry.list();
    if (options.provider) {
      models = models.filter((m) => m.provider === options.provider);
    }
    if (options.free) {
      models = models.filter((m) => m.costTier === 'free' || m.costTier === 'local');
    }

    const rows = models.map((m) => {
      const rate = resolveModelPricing({
        model: m.id,
        provider: m.provider,
        costTier: m.costTier,
        customPricing,
      });
      return {
        provider: m.provider,
        id: m.id,
        contextWindow: m.contextWindow ?? null,
        supportsTools: m.supportsTools,
        supportsStreaming: m.supportsStreaming,
        costTier: m.costTier,
        pricing: rate ?? null,
      };
    });

    if (options.json) {
      console.log(JSON.stringify(rows, null, 2));
      return;
    }

    if (rows.length === 0) {
      console.log('No models available. Configure a provider with `yukt provider add` or set an API key env var.');
      return;
    }

    console.log('PROVIDER          MODEL                              CTX       TOOLS  TIER     PRICE ($/1M in/out)');
    for (const r of rows) {
      const priceStr = r.pricing
        ? r.pricing.inputPer1M === 0 && r.pricing.outputPer1M === 0
          ? '$0.00 / $0.00'
          : `$${r.pricing.inputPer1M} / $${r.pricing.outputPer1M}`
        : 'unknown';
      console.log(
        `${r.provider.padEnd(17)} ${r.id.padEnd(34)} ${String(r.contextWindow ?? '?').padEnd(9)} ${String(r.supportsTools).padEnd(6)} ${r.costTier.padEnd(8)} ${priceStr}`,
      );
    }
  } finally {
    app.db?.close();
  }
}
