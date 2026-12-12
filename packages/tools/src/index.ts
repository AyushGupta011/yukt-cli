export * from './types.js';
export * from './gateway.js';
export * from './policy-engine.js';
export * from './policy-yaml.js';
export * from './permission-manager.js';
export * from './env-scrubber.js';
export * from './filesystem/read-file.js';
export * from './filesystem/write-file.js';
export * from './filesystem/edit-file.js';
export * from './filesystem/list-directory.js';
export * from './filesystem/search-files.js';
export * from './filesystem/search-code.js';
export * from './filesystem/glob-safety.js';
export * from './filesystem/path-security.js';
export * from './terminal/execute-command.js';
export * from './terminal/docker-sandbox.js';
export * from './web/web-fetch.js';
export * from './state/todo.js';
export * from './mcp/mcp-manager.js';
export * from './git/git-hardening.js';
export * from './git/git-tools.js';

import { readFileTool } from './filesystem/read-file.js';
import { writeFileTool } from './filesystem/write-file.js';
import { editFileTool } from './filesystem/edit-file.js';
import { listDirectoryTool } from './filesystem/list-directory.js';
import { searchFilesTool } from './filesystem/search-files.js';
import { searchCodeTool } from './filesystem/search-code.js';
import { executeCommandTool } from './terminal/execute-command.js';
import { webFetchTool } from './web/web-fetch.js';
import { todoTool } from './state/todo.js';
import {
  gitStatusTool, gitDiffTool, gitLogTool, gitBranchTool, gitCommitTool, gitPushTool
} from './git/git-tools.js';
import { PolicyEngine } from './policy-engine.js';
import { Tool } from './types.js';

export function createDefaultTools(policyEngine: PolicyEngine): Tool[] {
  return [
    readFileTool,
    writeFileTool,
    editFileTool,
    listDirectoryTool,
    searchFilesTool,
    searchCodeTool,
    executeCommandTool(policyEngine),
    webFetchTool,
    todoTool,
    gitStatusTool,
    gitDiffTool,
    gitLogTool,
    gitBranchTool,
    gitCommitTool,
    gitPushTool,
  ];
}
