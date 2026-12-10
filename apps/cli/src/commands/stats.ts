import fs from 'fs';
import { getSessionsDbPath } from '@yukt/config';
import {
  AgentRunRepository,
  Database,
  ProviderUsageSummary,
  SessionRepository,
  ToolCallRepository,
  UsageRepository,
} from '@yukt/storage';

export interface StatsReport {
  sessions: number;
  tokens: {
    input: number;
    output: number;
    total: number;
  };
  costUsd: number;
  unknownCostCalls: number;
  toolCalls: {
    total: number;
    failed: number;
    errorRate: number;
  };
  avgSteps: number;
  byProvider: ProviderUsageSummary[];
}

export function computeStatsReport(configDir?: string): StatsReport {
  const dbPath = getSessionsDbPath(configDir);
  if (!fs.existsSync(dbPath)) {
    return {
      sessions: 0,
      tokens: { input: 0, output: 0, total: 0 },
      costUsd: 0,
      unknownCostCalls: 0,
      toolCalls: { total: 0, failed: 0, errorRate: 0 },
      avgSteps: 0,
      byProvider: [],
    };
  }

  const db = new Database(dbPath);
  try {
    db.initialize();
    const sessions = new SessionRepository(db);
    const usage = new UsageRepository(db);
    const tools = new ToolCallRepository(db);
    const runs = new AgentRunRepository(db);

    const usageStats = usage.getOverallStats();
    const toolStats = tools.getAggregateStats();

    return {
      sessions: sessions.countAll(),
      tokens: {
        input: usageStats.inputTokens,
        output: usageStats.outputTokens,
        total: usageStats.totalTokens,
      },
      costUsd: usageStats.costUsd,
      unknownCostCalls: usageStats.unknownCostCalls,
      toolCalls: toolStats,
      avgSteps: Number(runs.getAverageSteps().toFixed(2)),
      byProvider: usageStats.byProvider,
    };
  } finally {
    db.close();
  }
}

export async function runStatsCommand(options: { json?: boolean; configDir?: string }): Promise<void> {
  const report = computeStatsReport(options.configDir);
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log('Yukt Usage Statistics');
  console.log('---------------------');
  console.log(`Sessions:         ${report.sessions}`);
  console.log(`Tokens:           ${report.tokens.total} (in: ${report.tokens.input}, out: ${report.tokens.output})`);
  console.log(
    `Total Cost (USD): $${report.costUsd.toFixed(4)}${report.unknownCostCalls > 0 ? ` (+ ${report.unknownCostCalls} unknown-pricing calls)` : ''}`,
  );
  console.log(
    `Tool Calls:       ${report.toolCalls.total} (failed: ${report.toolCalls.failed}, error rate: ${(report.toolCalls.errorRate * 100).toFixed(1)}%)`,
  );
  console.log(`Avg Steps / Run:  ${report.avgSteps}`);

  if (report.byProvider.length > 0) {
    console.log('\nBy Provider:');
    console.log('PROVIDER          CALLS   TOKENS     COST($)    AVG LATENCY');
    for (const p of report.byProvider) {
      console.log(
        `${p.provider.padEnd(17)} ${String(p.calls).padEnd(7)} ${String(p.totalTokens).padEnd(10)} ${p.costUsd.toFixed(4).padEnd(10)} ${p.avgLatencyMs}ms`,
      );
    }
  }
}
