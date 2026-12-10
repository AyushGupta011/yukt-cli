import pino from 'pino';

export function createLogger(name: string, options?: { level?: string; debug?: boolean }): pino.Logger {
  const isDebug = options?.debug ?? process.env.YUKT_DEBUG === '1';
  const level = options?.level ?? (isDebug ? 'debug' : 'info');
  
  return pino({
    name,
    level,
    transport: {
      target: 'pino-pretty',
      options: {
        colorize: true,
        ignore: 'pid,hostname',
        translateTime: 'SYS:standard',
      },
    },
  });
}
