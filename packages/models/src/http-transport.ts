import { AsyncLocalStorage } from 'async_hooks';
import { CancellationError, ProviderError } from './types.js';

export interface RetryObserverInfo {
  providerId: string;
  attempt: number;
  delayMs: number;
  reason: string;
}

const retryObserverStorage = new AsyncLocalStorage<(info: RetryObserverInfo) => void>();

export function runWithRetryObserver<T>(
  observer: (info: RetryObserverInfo) => void,
  fn: () => Promise<T>,
): Promise<T> {
  return retryObserverStorage.run(observer, fn);
}

export interface HttpTransportOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
  jitterRatio?: number;
  randomFn?: () => number;
  fetchFn?: typeof fetch;
  onRetry?: (info: { attempt: number; delayMs: number; reason: string }) => void;
}

const TRANSIENT_ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);

export function isTransientHttpStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

export function isTransientNetworkError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if (error instanceof TypeError) return true;

  const errObj = error as { code?: unknown; cause?: unknown; message?: unknown };
  const code = typeof errObj.code === 'string' ? errObj.code : undefined;
  if (code && TRANSIENT_ERROR_CODES.has(code)) return true;

  if (errObj.cause && typeof errObj.cause === 'object') {
    const causeCode = (errObj.cause as { code?: unknown }).code;
    if (typeof causeCode === 'string' && TRANSIENT_ERROR_CODES.has(causeCode)) return true;
  }

  const msg = typeof errObj.message === 'string' ? errObj.message.toLowerCase() : '';
  return (
    msg.includes('fetch failed') ||
    msg.includes('network') ||
    msg.includes('econnreset') ||
    msg.includes('socket hang up') ||
    msg.includes('timed out')
  );
}

export function parseRetryAfterMs(headerValue: string | null, nowMs = Date.now()): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.round(seconds * 1000);
    }
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, parsedDate - nowMs);
  }

  return undefined;
}

function computeBackoffMs(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
  jitterRatio: number,
  randomFn: () => number,
  retryAfterMs?: number,
): number {
  if (retryAfterMs !== undefined) {
    return Math.min(maxDelayMs, Math.max(0, retryAfterMs));
  }
  const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
  const clampedJitter = Math.max(0, Math.min(1, jitterRatio));
  const jitterOffset = (randomFn() * 2 - 1) * clampedJitter * exp;
  return Math.max(0, Math.min(maxDelayMs, Math.round(exp + jitterOffset)));
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new CancellationError());
  }
  if (ms <= 0) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CancellationError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function fetchWithRetry(
  url: string,
  options: RequestInit & HttpTransportOptions,
  providerId: string,
): Promise<Response> {
  const {
    maxRetries = 3,
    baseDelayMs = 200,
    maxDelayMs = 10000,
    timeoutMs = 60000,
    jitterRatio = 0.2,
    randomFn = Math.random,
    fetchFn = globalThis.fetch,
    onRetry,
    signal: rawSignal,
    ...requestInit
  } = options;
  const callerSignal = rawSignal ?? undefined;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (callerSignal?.aborted) {
      throw new CancellationError();
    }

    const attemptController = new AbortController();
    let timedOut = false;

    const onCallerAbort = () => {
      attemptController.abort();
    };
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

    const timeoutTimer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            attemptController.abort();
          }, timeoutMs)
        : undefined;

    try {
      const response = await fetchFn(url, {
        ...requestInit,
        signal: attemptController.signal,
      });

      if (response.ok) {
        return response;
      }

      const bodyText = await response.text().catch(() => '');
      const retryable = isTransientHttpStatus(response.status);
      const err = new ProviderError(
        `HTTP ${response.status}: ${bodyText}`,
        providerId,
        retryable,
      );

      if (!retryable || attempt >= maxRetries) {
        throw err;
      }

      const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after') ?? null);
      const delayMs = computeBackoffMs(
        attempt,
        baseDelayMs,
        maxDelayMs,
        jitterRatio,
        randomFn,
        retryAfterMs,
      );
      onRetry?.({ attempt: attempt + 1, delayMs, reason: `HTTP ${response.status}` });
      retryObserverStorage.getStore()?.({
        providerId,
        attempt: attempt + 1,
        delayMs,
        reason: `HTTP ${response.status}`,
      });
      await abortableSleep(delayMs, callerSignal);
    } catch (error: unknown) {
      if (callerSignal?.aborted || error instanceof CancellationError) {
        throw new CancellationError();
      }

      const isTimeoutAbort =
        timedOut ||
        (error instanceof Error && error.name === 'TimeoutError');

      if (error instanceof Error && error.name === 'AbortError' && !timedOut) {
        throw new CancellationError();
      }

      if (error instanceof ProviderError) {
        if (!error.retryable || attempt >= maxRetries) {
          throw error;
        }
        const delayMs = computeBackoffMs(attempt, baseDelayMs, maxDelayMs, jitterRatio, randomFn);
        onRetry?.({ attempt: attempt + 1, delayMs, reason: error.message });
        retryObserverStorage.getStore()?.({
          providerId,
          attempt: attempt + 1,
          delayMs,
          reason: error.message,
        });
        await abortableSleep(delayMs, callerSignal);
        continue;
      }

      const transient = isTimeoutAbort || isTransientNetworkError(error);
      const message = isTimeoutAbort
        ? `Request timed out after ${timeoutMs}ms`
        : `Network error: ${error instanceof Error ? error.message : String(error)}`;

      if (!transient || attempt >= maxRetries) {
        throw new ProviderError(message, providerId, transient);
      }

      const delayMs = computeBackoffMs(attempt, baseDelayMs, maxDelayMs, jitterRatio, randomFn);
      onRetry?.({ attempt: attempt + 1, delayMs, reason: message });
      retryObserverStorage.getStore()?.({
        providerId,
        attempt: attempt + 1,
        delayMs,
        reason: message,
      });
      await abortableSleep(delayMs, callerSignal);
    } finally {
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
      }
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  }

  throw new ProviderError('Exhausted retries', providerId, true);
}
