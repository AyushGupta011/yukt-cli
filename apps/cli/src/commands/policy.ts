import * as path from 'path';
import { ProjectTrustStore } from '@yukt/config';
import { PolicyEngine, PolicyEvaluationResult } from '@yukt/tools';

export interface PolicyCheckOptions {
  tool?: string;
  path?: string;
  url?: string;
  directory?: string;
  configDir?: string;
  trust?: boolean;
  json?: boolean;
}

export interface PolicyCheckReport {
  tool: string;
  input: Record<string, unknown>;
  decision: PolicyEvaluationResult['decision'];
  source: PolicyEvaluationResult['source'];
  reason: string;
  loadedFiles: string[];
  segments?: string[];
  matchedRule?: {
    source?: string;
    filePath?: string;
    ruleIndex?: number;
    tool?: string;
    action: string;
    reason: string;
  };
}

export function explainPolicyCheck(
  target: string,
  options: PolicyCheckOptions = {},
): PolicyCheckReport {
  const workspaceDir = options.directory ? path.resolve(options.directory) : process.cwd();
  const toolName = options.tool || 'execute_command';

  const trustStore = new ProjectTrustStore(options.configDir);
  const trustStatus = trustStore.checkTrust(workspaceDir);
  const trustedDirectory = options.trust ?? trustStatus.trusted;

  const engine = PolicyEngine.fromWorkspace({
    workspaceDir,
    configDir: options.configDir,
    trustedDirectory,
  });

  const input: Record<string, unknown> = {};
  if (toolName === 'execute_command') {
    input.command = target;
  } else if (options.path || ['read_file', 'write_file', 'edit_file', 'create_file'].includes(toolName)) {
    input.path = options.path ?? target;
  } else if (options.url || toolName === 'web_fetch') {
    input.url = options.url ?? target;
  } else {
    input.command = target;
    input.argument = target;
  }

  const evalRes = engine.evaluateToolPolicy({
    toolName,
    input,
    workspaceDir,
  });

  return {
    tool: toolName,
    input,
    decision: evalRes.decision,
    source: evalRes.source,
    reason: evalRes.reason || `Evaluated to "${evalRes.decision}".`,
    loadedFiles: [...(evalRes.loadedPolicyFiles ?? [])],
    segments: evalRes.segments,
    matchedRule: evalRes.matchedRule
      ? {
          source: evalRes.matchedRule.source,
          filePath: evalRes.matchedRule.filePath,
          ruleIndex: evalRes.matchedRule.ruleIndex,
          tool: evalRes.matchedRule.tool,
          action: evalRes.matchedRule.decision,
          reason: evalRes.matchedRule.reason,
        }
      : undefined,
  };
}

export async function runPolicyCheckCommand(
  target: string,
  options: PolicyCheckOptions,
): Promise<void> {
  const report = explainPolicyCheck(target, options);

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.decision === 'deny' || report.decision === 'block' ? 1 : 0;
    return;
  }

  console.log(`Tool:     ${report.tool}`);
  console.log(`Decision: ${report.decision.toUpperCase()}`);
  console.log(`Source:   ${report.source}`);
  console.log(`Reason:   ${report.reason}`);
  if (report.segments && report.segments.length > 0) {
    console.log(`Segments: ${report.segments.map((s) => JSON.stringify(s)).join(' | ')}`);
  }
  if (report.matchedRule) {
    console.log(
      `Rule:     ${report.matchedRule.source || 'custom'} #${report.matchedRule.ruleIndex ?? '?'} (${report.matchedRule.filePath || 'programmatic'})`,
    );
  }
  console.log(
    `Policy files: ${report.loadedFiles.length > 0 ? report.loadedFiles.join(', ') : '(none loaded; using built-in defaults)'}`,
  );
}
