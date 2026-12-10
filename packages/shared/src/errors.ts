export class YuktError extends Error {
  code: string;
  context?: Record<string, unknown>;
  constructor(message: string, code: string, context?: Record<string, unknown>) {
    super(message);
    this.name = 'YuktError';
    this.code = code;
    this.context = context;
  }
}

export class ConfigError extends YuktError {
  constructor(message: string, context?: Record<string, unknown>) { super(message, 'CONFIG_ERROR', context); this.name = 'ConfigError'; }
}
export class ProviderError extends YuktError {
  provider: string;
  statusCode?: number;
  retryable: boolean;
  constructor(message: string, provider: string, statusCode?: number, retryable = false, context?: Record<string, unknown>) {
    super(message, 'PROVIDER_ERROR', context);
    this.name = 'ProviderError';
    this.provider = provider;
    this.statusCode = statusCode;
    this.retryable = retryable;
  }
}
export class ToolError extends YuktError {
  toolName: string;
  constructor(message: string, toolName: string, context?: Record<string, unknown>) {
    super(message, 'TOOL_ERROR', context);
    this.name = 'ToolError';
    this.toolName = toolName;
  }
}
export class SafetyError extends YuktError {
  violationType: string;
  constructor(message: string, violationType: string, context?: Record<string, unknown>) {
    super(message, 'SAFETY_ERROR', context);
    this.name = 'SafetyError';
    this.violationType = violationType;
  }
}
export class SessionError extends YuktError {
  constructor(message: string, context?: Record<string, unknown>) { super(message, 'SESSION_ERROR', context); this.name = 'SessionError'; }
}
export class ContextError extends YuktError {
  constructor(message: string, context?: Record<string, unknown>) { super(message, 'CONTEXT_ERROR', context); this.name = 'ContextError'; }
}
export class CancellationError extends YuktError {
  constructor(message: string = 'Operation cancelled', context?: Record<string, unknown>) { super(message, 'CANCELLATION_ERROR', context); this.name = 'CancellationError'; }
}
export class BudgetExceededError extends YuktError {
  limitName: string; limit: number; actual: number;
  constructor(message: string, limitName: string, limit: number, actual: number, context?: Record<string, unknown>) {
    super(message, 'BUDGET_EXCEEDED', context);
    this.name = 'BudgetExceededError';
    this.limitName = limitName; this.limit = limit; this.actual = actual;
  }
}
export class PermissionDeniedError extends YuktError {
  constructor(message: string, context?: Record<string, unknown>) { super(message, 'PERMISSION_DENIED', context); this.name = 'PermissionDeniedError'; }
}
