import pino from 'pino';

export interface YuktLogger {
  info(objOrMsg: unknown, ...args: unknown[]): void;
  warn(objOrMsg: unknown, ...args: unknown[]): void;
  error(objOrMsg: unknown, ...args: unknown[]): void;
  debug(objOrMsg: unknown, ...args: unknown[]): void;
}

export interface LoggerOptions {
  level?: string;
  debug?: boolean;
  silent?: boolean;
  logFile?: string;
}

export function createLogger(name: string, options?: LoggerOptions): YuktLogger {
  const isDebug = options?.debug ?? process.env.YUKT_DEBUG === '1';
  const level = options?.silent
    ? 'silent'
    : options?.level ?? (isDebug ? 'debug' : 'warn');

  const destination = options?.logFile
    ? pino.destination({ dest: options.logFile, mkdir: true, sync: false })
    : pino.destination({ dest: 2, sync: false });

  return pino(
    {
      name,
      level,
      redact: {
        paths: ['apiKey', '*.apiKey', 'token', '*.token', 'secret', '*.secret', 'password', '*.password'],
        censor: '[REDACTED]',
      },
    },
    destination,
  );
}
