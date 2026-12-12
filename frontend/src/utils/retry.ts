import { ApiError, OfflineError } from '../api/client';

const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const NON_RETRYABLE_CODES = new Set([
  'insufficient_storage',
  'storage_quota_exceeded',
  'quota_exceeded',
  'unsupported_media_type',
  'invalid_input',
  'payload_too_large',
  'duplicate_media',
  'duplicate_comic',
]);

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  signal?: AbortSignal;
  shouldAbort?: () => boolean;
  isRetryable?: (err: unknown) => boolean;
  onRetry?: (attempt: number, err: unknown, delayMs: number) => void | Promise<void>;
}

/**
 * Returns true when an upload error is transient (network drop, 429, 408, 500-504)
 * and safe to retry automatically without user intervention.
 */
export function isRetryableUploadError(err: unknown): boolean {
  if (!err) return false;
  if ((err instanceof DOMException || err instanceof Error) && err.name === 'AbortError') {
    return false;
  }
  if (err instanceof OfflineError) {
    return true;
  }
  if (err instanceof ApiError) {
    if (err.code && NON_RETRYABLE_CODES.has(err.code)) {
      return false;
    }
    return RETRYABLE_STATUSES.has(err.status);
  }
  // Browser fetch throws TypeError on transient TCP/DNS/connection drops.
  if (err instanceof TypeError) {
    return true;
  }
  return false;
}

/**
 * Waits for `ms` milliseconds while respecting AbortSignal cancellation.
 */
export function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Executes an async operation with exponential backoff retries on transient failures.
 */
export async function retryWithBackoff<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const maxRetries = Math.max(0, options.maxRetries ?? 4);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 800);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 8000);
  const canRetry = options.isRetryable ?? isRetryableUploadError;

  let attempt = 0;
  for (;;) {
    if (options.signal?.aborted || options.shouldAbort?.()) {
      throw new DOMException('Aborted', 'AbortError');
    }

    try {
      return await fn(attempt);
    } catch (err) {
      if (
        options.signal?.aborted ||
        options.shouldAbort?.() ||
        attempt >= maxRetries ||
        !canRetry(err)
      ) {
        throw err;
      }

      const delayMs =
        baseDelayMs === 0 ? 0 : Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
      attempt += 1;

      if (options.onRetry) {
        await options.onRetry(attempt, err, delayMs);
      }

      if (options.signal?.aborted || options.shouldAbort?.()) {
        throw new DOMException('Aborted', 'AbortError');
      }

      if (delayMs > 0) {
        await abortableDelay(delayMs, options.signal);
      }
    }
  }
}
