export const APP_NAME = 'yukt';
export const APP_VERSION = '0.1.0';
export const CONFIG_DIR_NAME = '.yukt';
export const DEFAULT_OLLAMA_URL = 'http://localhost:11434';
export const DEFAULT_MAX_TOOL_CALLS = 100;
export const DEFAULT_INTERACTIVE_MAX_ITERATIONS = 40;
export const DEFAULT_HEADLESS_MAX_ITERATIONS = 25;
export const DEFAULT_ITERATION_EXTENSION = 20;
export const DEFAULT_MAX_AGENT_ITERATIONS = DEFAULT_INTERACTIVE_MAX_ITERATIONS;
export const DEFAULT_MAX_RUNTIME_SECONDS = 1800;
export const DEFAULT_MAX_CONTEXT_TOKENS = 50000;
export const DEFAULT_MAX_OUTPUT_BYTES = 1048576;
export const DEFAULT_COMMAND_TIMEOUT_MS = 60000;
export const DEFAULT_DEBUG_RETRIES = 3;

export const IGNORED_DIRS = ['node_modules', '.git', 'dist', 'build', 'coverage', '.cache', '__pycache__', '.next', '.nuxt', 'target', 'vendor'];
export const IGNORED_FILES = ['.env', '.env.local', '.env.production', 'credentials.json'];

export const SENSITIVE_PATTERNS = [
  /(?:api[_-]?key|access[_-]?token|secret|password|bearer)[=:\s]+["']?([a-zA-Z0-9_.-]{10,})["']?/i,
  /ghp_[a-zA-Z0-9]{36}/,
  /sk-[a-zA-Z0-9]{48}/,
];
