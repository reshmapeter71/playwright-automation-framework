import path from 'path';
import { maskSensitiveData } from './sanitization';

const DEFAULT_RETRY_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_INITIAL_DELAY_MS = 200;
const DEFAULT_RETRY_MAX_DELAY_MS = 10_000;
const DEFAULT_RETRY_BACKOFF_FACTOR = 2;
const UNSERIALIZABLE_FALLBACK = '[Unserializable]';

/**
 * Configuration options for {@link retryWithBackoff}.
 */
export interface RetryOptions {
  /** Maximum total attempts including the initial execution (`>= 1`, defaults to `3`). */
  readonly maxAttempts?: number;
  /** Initial delay in milliseconds before the first retry (`>= 0`, defaults to `200`). */
  readonly initialDelayMs?: number;
  /** Upper bound in milliseconds for any backoff delay (`>= 0`, defaults to `max(initialDelayMs, 10000)`). */
  readonly maxDelayMs?: number;
  /** Exponential multiplier applied between retries (`>= 1`, defaults to `2`). */
  readonly backoffFactor?: number;
  /** Optional predicate determining whether a thrown error should trigger another retry. */
  readonly shouldRetry?: (error: unknown, attempt: number) => boolean;
  /** Optional hook invoked before waiting for the next retry attempt. */
  readonly onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
  /** Optional `AbortSignal` used to cancel retries before execution or during backoff delays. */
  readonly signal?: AbortSignal;
}

/**
 * Checks whether a value is a plain object (`Object.prototype` or `null` prototype)
 * and not `null`, an array, or a built-in/custom class instance such as `Date`, `RegExp`,
 * `Map`, `Set`, or `Error`.
 *
 * @param value - Arbitrary value to inspect.
 * @returns `true` if `value` is a plain key-value record.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Recursively freezes arrays and plain objects while ignoring primitives, `null`,
 * and non-plain objects. Circular references are safely tracked via a `WeakSet`.
 *
 * @typeParam T - Input value type.
 * @param value - Value to recursively freeze.
 * @param seen - Optional cycle-tracking set for internal recursive calls.
 * @returns Deeply frozen view of `value` when applicable, or the original value for primitives/`null`.
 */
export function deepFreeze<T>(
  value: T,
  seen: WeakSet<object> = new WeakSet<object>()
): Readonly<T> {
  if (value === null || typeof value !== 'object') {
    return value as Readonly<T>;
  }

  if (!Array.isArray(value) && !isPlainObject(value)) {
    return value as Readonly<T>;
  }

  if (seen.has(value)) {
    return value as Readonly<T>;
  }

  seen.add(value);

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (i in value) {
        deepFreeze(value[i], seen);
      }
    }
  } else {
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor !== undefined && 'value' in descriptor) {
        deepFreeze(descriptor.value, seen);
      }
    }
  }

  return Object.freeze(value) as Readonly<T>;
}

/**
 * Formats a duration in milliseconds into a concise human-readable string.
 * Non-finite and negative values safely normalize to `'0ms'`.
 *
 * @param durationMs - Elapsed duration in milliseconds.
 * @returns Formatted string (e.g., `'0ms'`, `'450ms'`, `'1.25s'`, or `'1m 5.0s'`).
 */
export function formatDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return '0ms';
  }

  if (durationMs < 1000) {
    const roundedMs = Math.round(durationMs);
    if (roundedMs < 1000) {
      return `${roundedMs}ms`;
    }
  }

  if (durationMs < 60_000) {
    const roundedSeconds = Number((durationMs / 1000).toFixed(2));
    if (roundedSeconds < 60) {
      return `${roundedSeconds.toFixed(2)}s`;
    }
  }

  let minutes = Math.floor(durationMs / 60_000);
  let remainingSeconds = Number(((durationMs % 60_000) / 1000).toFixed(1));
  if (remainingSeconds >= 60) {
    minutes += 1;
    remainingSeconds = 0;
  }

  return `${minutes}m ${remainingSeconds.toFixed(1)}s`;
}

/**
 * Safely serializes an arbitrary value to JSON after masking sensitive fields and
 * converting `bigint` values to strings. Never throws on circular structures,
 * unreadable getters, or unexpected serialization failures.
 *
 * @param value - Arbitrary value to serialize.
 * @param space - Optional indentation spacing passed to `JSON.stringify`.
 * @returns Sanitized JSON string, `'undefined'` for top-level `undefined`, or `'[Unserializable]'` on failure.
 */
export function safeJsonStringify(value: unknown, space?: number): string {
  try {
    const sanitized = maskSensitiveData(value);
    const serialized = JSON.stringify(
      sanitized,
      (_key: string, currentValue: unknown): unknown =>
        typeof currentValue === 'bigint' ? currentValue.toString() : currentValue,
      space
    );

    return serialized ?? 'undefined';
  } catch {
    return UNSERIALIZABLE_FALLBACK;
  }
}

/**
 * Resolves a relative path against `baseDir` (or `process.cwd()`), preserving
 * already-absolute paths verbatim.
 *
 * @param relativeOrAbsolutePath - Target file or directory path.
 * @param baseDir - Optional base directory for resolving relative paths.
 * @returns Resolved or preserved absolute path.
 * @throws {Error} When `relativeOrAbsolutePath` is blank after trimming.
 */
export function resolveProjectPath(
  relativeOrAbsolutePath: string,
  baseDir?: string
): string {
  const trimmed = relativeOrAbsolutePath.trim();
  if (trimmed === '') {
    throw new Error('Path must be a non-empty string.');
  }

  if (path.isAbsolute(trimmed)) {
    return trimmed;
  }

  return path.resolve(baseDir ?? process.cwd(), trimmed);
}

/**
 * Joins a base URL and a relative path segment cleanly without introducing duplicate
 * slashes, stripping protocol slashes (e.g., `http://`), or altering query/hash suffixes.
 *
 * @param baseUrl - Non-empty base URL (e.g., `'https://api.example.com/v1/'`).
 * @param pathSegment - Path, query string, and/or hash fragment to append.
 * @returns Normalized joined URL string.
 * @throws {Error} When `baseUrl` is blank after trimming.
 */
export function joinUrl(baseUrl: string, pathSegment: string): string {
  const trimmedBase = baseUrl.trim();
  if (trimmedBase === '') {
    throw new Error('Base URL must be a non-empty string.');
  }

  const trimmedSegment = pathSegment.trim();
  const normalizedBase =
    trimmedBase === '/' ? '/' : trimmedBase.replace(/\/+$/, '');

  if (trimmedSegment === '') {
    return normalizedBase;
  }

  if (trimmedSegment.startsWith('?') || trimmedSegment.startsWith('#')) {
    return `${normalizedBase}${trimmedSegment}`;
  }

  const queryIndex = trimmedSegment.indexOf('?');
  const hashIndex = trimmedSegment.indexOf('#');
  const suffixIndex =
    queryIndex !== -1 && hashIndex !== -1
      ? Math.min(queryIndex, hashIndex)
      : Math.max(queryIndex, hashIndex);

  const rawPathPart =
    suffixIndex === -1 ? trimmedSegment : trimmedSegment.slice(0, suffixIndex);
  const suffixPart =
    suffixIndex === -1 ? '' : trimmedSegment.slice(suffixIndex);

  const normalizedPathPart = rawPathPart
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/');

  if (normalizedPathPart === '') {
    return suffixPart === '' ? normalizedBase : `${normalizedBase}${suffixPart}`;
  }

  if (normalizedBase === '/') {
    return `/${normalizedPathPart}${suffixPart}`;
  }

  return `${normalizedBase}/${normalizedPathPart}${suffixPart}`;
}

/**
 * Converts an aborted `AbortSignal` into an `Error` instance while preserving an
 * existing `Error` reason when provided.
 */
function createAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) {
    return reason;
  }

  const message =
    typeof reason === 'string' && reason.trim() !== ''
      ? reason
      : 'Operation was aborted.';
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

/**
 * Delays execution for `delayMs` milliseconds while listening for abort notifications
 * and cleaning up timers and listeners on settlement.
 */
function waitWithAbort(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal));
  }

  if (delayMs <= 0) {
    return Promise.resolve();
  }

  if (signal === undefined) {
    return new Promise<void>((resolve) => {
      setTimeout(resolve, delayMs);
    });
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false;

    const onAbort = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timerId);
      reject(createAbortError(signal));
    };

    const timerId = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);

    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Validates retry numeric parameters and normalizes defaults.
 */
function normalizeRetryOptions(options?: RetryOptions): {
  readonly maxAttempts: number;
  readonly initialDelayMs: number;
  readonly maxDelayMs: number;
  readonly backoffFactor: number;
  readonly shouldRetry: (error: unknown, attempt: number) => boolean;
  readonly onRetry:
    | ((error: unknown, attempt: number, delayMs: number) => void)
    | undefined;
  readonly signal: AbortSignal | undefined;
} {
  const maxAttempts = options?.maxAttempts ?? DEFAULT_RETRY_MAX_ATTEMPTS;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error(
      `Invalid maxAttempts (${maxAttempts}): expected an integer >= 1.`
    );
  }

  const initialDelayMs =
    options?.initialDelayMs ?? DEFAULT_RETRY_INITIAL_DELAY_MS;
  if (!Number.isFinite(initialDelayMs) || initialDelayMs < 0) {
    throw new Error(
      `Invalid initialDelayMs (${initialDelayMs}): expected a finite number >= 0.`
    );
  }

  const backoffFactor =
    options?.backoffFactor ?? DEFAULT_RETRY_BACKOFF_FACTOR;
  if (!Number.isFinite(backoffFactor) || backoffFactor < 1) {
    throw new Error(
      `Invalid backoffFactor (${backoffFactor}): expected a finite number >= 1.`
    );
  }

  const maxDelayMs =
    options?.maxDelayMs ?? Math.max(initialDelayMs, DEFAULT_RETRY_MAX_DELAY_MS);
  if (!Number.isFinite(maxDelayMs) || maxDelayMs < 0) {
    throw new Error(
      `Invalid maxDelayMs (${maxDelayMs}): expected a finite number >= 0.`
    );
  }

  return {
    maxAttempts,
    initialDelayMs,
    maxDelayMs,
    backoffFactor,
    shouldRetry: options?.shouldRetry ?? (() => true),
    onRetry: options?.onRetry,
    signal: options?.signal,
  };
}

/**
 * Retries an asynchronous operation using exponential backoff.
 *
 * Strictly intended for non-UI infrastructure, HTTP API, and WebSocket operations
 * (such as transient connection or transport retries). Never use this helper for
 * UI interactions or assertions, which must rely on Playwright's native auto-waiting
 * and web-first assertions.
 *
 * @typeParam T - Resolved return type of the asynchronous operation.
 * @param operation - Asynchronous callback receiving the 1-based attempt number.
 * @param options - Optional retry configuration, backoff bounds, callbacks, and `AbortSignal`.
 * @returns Promise resolving with the operation's return value on success.
 * @throws {Error} When retry options are invalid (`maxAttempts < 1`, `initialDelayMs < 0`,
 *   `backoffFactor < 1`, or invalid `maxDelayMs`), or when aborted via `AbortSignal`.
 * @throws {unknown} The last error thrown by `operation` when attempts are exhausted or `shouldRetry` returns `false`.
 */
export async function retryWithBackoff<T>(
  operation: (attempt: number) => Promise<T>,
  options?: RetryOptions
): Promise<T> {
  const {
    maxAttempts,
    initialDelayMs,
    maxDelayMs,
    backoffFactor,
    shouldRetry,
    onRetry,
    signal,
  } = normalizeRetryOptions(options);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) {
      throw createAbortError(signal);
    }

    try {
      return await operation(attempt);
    } catch (error: unknown) {
      if (signal?.aborted) {
        throw createAbortError(signal);
      }

      if (attempt >= maxAttempts || !shouldRetry(error, attempt)) {
        throw error;
      }

      if (signal?.aborted) {
        throw createAbortError(signal);
      }

      const rawDelay = initialDelayMs * Math.pow(backoffFactor, attempt - 1);
      const delayMs = Math.min(rawDelay, maxDelayMs);

      onRetry?.(error, attempt, delayMs);

      await waitWithAbort(delayMs, signal);
    }
  }

  // Unreachable because maxAttempts >= 1 always returns or throws inside the loop.
  throw new Error('Retry loop terminated unexpectedly.');
}
