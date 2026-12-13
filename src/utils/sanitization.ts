/**
 * Layer 0 pure sanitization utilities for masking sensitive data across strings,
 * URLs, records, errors, and deeply nested values.
 *
 * Zero internal imports: must remain independent of framework layers.
 */

/** Replacement string used for redacted sensitive values. */
export const REDACTED_VALUE = '[REDACTED]' as const;

const MAX_DEPTH_VALUE = '[MaxDepth]' as const;
const CIRCULAR_VALUE = '[Circular]' as const;
const UNREADABLE_VALUE = '[Unreadable]' as const;
const FUNCTION_VALUE = '[Function]' as const;
const BINARY_VALUE = '[Binary]' as const;
const DEFAULT_MAX_DEPTH = 10;

/**
 * Case-insensitive patterns matching sensitive key, header, and parameter names.
 */
export const SENSITIVE_KEY_PATTERNS: readonly RegExp[] = [
  /password/i,
  /passwd/i,
  /pwd/i,
  /token/i,
  /access[_-]?token/i,
  /refresh[_-]?token/i,
  /id[_-]?token/i,
  /authorization/i,
  /api[_-]?key/i,
  /secret/i,
  /client[_-]?secret/i,
  /private[_-]?key/i,
  /cookie/i,
  /set[_-]?cookie/i,
  /session[_-]?id/i,
  /bearer/i,
  /credential/i,
] as const;

const URL_CREDENTIALS_PATTERN =
  /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^:\s/@?#]+):([^@\s/?#]+)@/g;

const AUTH_SCHEME_SECRET_PATTERN =
  /\b(Bearer|Basic)[ \t]+(\[REDACTED\]|[^\s"'`<>)}\],;]+)/gi;

const INLINE_SECRET_KV_PATTERN = new RegExp(
  `\\b([a-zA-Z0-9_.-]*(?:${SENSITIVE_KEY_PATTERNS.map((pattern) => pattern.source).join('|')})[a-zA-Z0-9_.-]*)=("[^"]*"|'[^']*'|\\[REDACTED\\]|[^\\s&;,"')}\\]#]+)`,
  'gi'
);

const FALLBACK_QUERY_PARAM_PATTERN = /([?&])([^=&#?\s]+)=([^&#\s]*)/g;

/**
 * Checks whether a key, header name, or query parameter name is considered sensitive.
 *
 * @param key - Property, header, or query parameter name to evaluate.
 * @returns `true` if the key matches any pattern in {@link SENSITIVE_KEY_PATTERNS}.
 */
export function isSensitiveKey(key: string): boolean {
  if (key.trim() === '') {
    return false;
  }
  return SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

/**
 * Masks sensitive credentials and secret fragments embedded inside arbitrary strings,
 * including `Bearer`/`Basic` tokens, URL userinfo passwords, and `key=value` secret pairs.
 *
 * @param input - Raw string that may contain embedded secrets.
 * @returns Sanitized string with detected secrets replaced by {@link REDACTED_VALUE}.
 */
export function maskStringSecrets(input: string): string {
  if (input === '') {
    return input;
  }

  let result = input.replace(
    URL_CREDENTIALS_PATTERN,
    (_match: string, protocol: string, username: string): string =>
      `${protocol}${username}:${REDACTED_VALUE}@`
  );

  result = result.replace(
    AUTH_SCHEME_SECRET_PATTERN,
    (_match: string, scheme: string): string => `${scheme} ${REDACTED_VALUE}`
  );

  result = result.replace(
    INLINE_SECRET_KV_PATTERN,
    (_match: string, key: string, rawValue: string): string => {
      if (rawValue.startsWith('"') && rawValue.endsWith('"')) {
        return `${key}="${REDACTED_VALUE}"`;
      }
      if (rawValue.startsWith("'") && rawValue.endsWith("'")) {
        return `${key}='${REDACTED_VALUE}'`;
      }
      return `${key}=${REDACTED_VALUE}`;
    }
  );

  return result;
}

/**
 * Defines an enumerable own data property safely without triggering prototype setters.
 */
function definePlainProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * Reads an object property safely, masking sensitive keys and catching throwing getters.
 */
function readAndMaskProperty(
  obj: object,
  key: string,
  depth: number,
  maxDepth: number,
  seen: WeakSet<object>
): unknown {
  if (isSensitiveKey(key)) {
    return REDACTED_VALUE;
  }

  let rawValue: unknown;
  try {
    rawValue = (obj as Record<string, unknown>)[key];
  } catch {
    return UNREADABLE_VALUE;
  }

  return maskValueRecursive(rawValue, depth, maxDepth, seen);
}

/**
 * Recursively sanitizes an array, handling sparse indices and throwing element getters.
 */
function maskArray(
  items: readonly unknown[],
  depth: number,
  maxDepth: number,
  seen: WeakSet<object>
): unknown[] {
  const result: unknown[] = [];
  for (let i = 0; i < items.length; i++) {
    if (!(i in items)) {
      result.push(undefined);
      continue;
    }

    let item: unknown;
    try {
      item = items[i];
    } catch {
      result.push(UNREADABLE_VALUE);
      continue;
    }

    result.push(maskValueRecursive(item, depth + 1, maxDepth, seen));
  }
  return result;
}

/**
 * Safely serializes an `Error` into a plain object with masked message, stack, cause, and properties.
 */
function maskError(
  error: Error,
  depth: number,
  maxDepth: number,
  seen: WeakSet<object>
): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  const readStringField = (
    field: 'name' | 'message' | 'stack',
    shouldMask: boolean
  ): string | undefined => {
    try {
      const value = error[field];
      if (typeof value !== 'string') {
        return undefined;
      }
      return shouldMask ? maskStringSecrets(value) : value;
    } catch {
      return UNREADABLE_VALUE;
    }
  };

  definePlainProperty(result, 'name', readStringField('name', false) ?? 'Error');
  definePlainProperty(result, 'message', readStringField('message', true) ?? '');

  const stack = readStringField('stack', true);
  if (stack !== undefined) {
    definePlainProperty(result, 'stack', stack);
  }

  try {
    if ('cause' in error && error.cause !== undefined) {
      definePlainProperty(
        result,
        'cause',
        maskValueRecursive(error.cause, depth + 1, maxDepth, seen)
      );
    }
  } catch {
    definePlainProperty(result, 'cause', UNREADABLE_VALUE);
  }

  try {
    if ('errors' in error) {
      const nestedErrors = (error as { errors?: unknown }).errors;
      if (nestedErrors !== undefined) {
        definePlainProperty(
          result,
          'errors',
          maskValueRecursive(nestedErrors, depth + 1, maxDepth, seen)
        );
      }
    }
  } catch {
    definePlainProperty(result, 'errors', UNREADABLE_VALUE);
  }

  let keys: string[];
  try {
    keys = Object.keys(error);
  } catch {
    return result;
  }

  for (const key of keys) {
    if (
      key === 'name' ||
      key === 'message' ||
      key === 'stack' ||
      key === 'cause' ||
      key === 'errors'
    ) {
      continue;
    }
    definePlainProperty(
      result,
      key,
      readAndMaskProperty(error, key, depth + 1, maxDepth, seen)
    );
  }

  return result;
}

/**
 * Converts a `Map` key into a sanitized string representation for plain-object output.
 */
function formatMapKey(
  rawKey: unknown,
  depth: number,
  maxDepth: number,
  seen: WeakSet<object>
): string {
  if (typeof rawKey === 'string') {
    return maskStringSecrets(rawKey);
  }
  if (
    rawKey === null ||
    rawKey === undefined ||
    typeof rawKey === 'number' ||
    typeof rawKey === 'boolean' ||
    typeof rawKey === 'bigint' ||
    typeof rawKey === 'symbol'
  ) {
    return String(rawKey);
  }

  const maskedKey = maskValueRecursive(rawKey, depth + 1, maxDepth, seen);
  if (typeof maskedKey === 'string') {
    return maskedKey;
  }
  try {
    return JSON.stringify(maskedKey) ?? String(maskedKey);
  } catch {
    return String(maskedKey);
  }
}

/**
 * Converts a `Map` into a sanitized plain object with masked keys and values.
 */
function maskMap(
  map: ReadonlyMap<unknown, unknown>,
  depth: number,
  maxDepth: number,
  seen: WeakSet<object>
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [rawKey, rawValue] of map.entries()) {
    const key = formatMapKey(rawKey, depth, maxDepth, seen);
    const value = isSensitiveKey(key)
      ? REDACTED_VALUE
      : maskValueRecursive(rawValue, depth + 1, maxDepth, seen);
    definePlainProperty(result, key, value);
  }
  return result;
}

/**
 * Converts a `Set` into a sanitized array with each element recursively masked.
 */
function maskSet(
  set: ReadonlySet<unknown>,
  depth: number,
  maxDepth: number,
  seen: WeakSet<object>
): unknown[] {
  const result: unknown[] = [];
  for (const item of set.values()) {
    result.push(maskValueRecursive(item, depth + 1, maxDepth, seen));
  }
  return result;
}

/**
 * Converts a `URLSearchParams` instance into a sanitized plain object.
 */
function maskUrlSearchParams(params: URLSearchParams): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of params.entries()) {
    definePlainProperty(
      result,
      key,
      isSensitiveKey(key) ? REDACTED_VALUE : maskStringSecrets(value)
    );
  }
  return result;
}

/**
 * Sanitizes enumerable own properties of a plain/record object.
 */
function maskPlainObject(
  obj: object,
  depth: number,
  maxDepth: number,
  seen: WeakSet<object>
): Record<string, unknown> | typeof UNREADABLE_VALUE {
  let keys: string[];
  try {
    keys = Object.keys(obj);
  } catch {
    return UNREADABLE_VALUE;
  }

  const result: Record<string, unknown> = {};
  for (const key of keys) {
    definePlainProperty(
      result,
      key,
      readAndMaskProperty(obj, key, depth + 1, maxDepth, seen)
    );
  }
  return result;
}

/**
 * Recursively masks sensitive data up to `maxDepth`, tracking active ancestors in `seen`.
 */
function maskValueRecursive(
  value: unknown,
  depth: number,
  maxDepth: number,
  seen: WeakSet<object>
): unknown {
  if (depth > maxDepth) {
    return MAX_DEPTH_VALUE;
  }

  if (value === null || value === undefined) {
    return value;
  }

  switch (typeof value) {
    case 'string':
      return maskStringSecrets(value);
    case 'number':
    case 'boolean':
      return value;
    case 'bigint':
    case 'symbol':
      return value.toString();
    case 'function':
      return FUNCTION_VALUE;
    case 'object':
      break;
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }

  if (value instanceof RegExp) {
    return value.toString();
  }

  if (value instanceof URL) {
    return sanitizeUrl(value.toString());
  }

  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return BINARY_VALUE;
  }

  if (seen.has(value)) {
    return CIRCULAR_VALUE;
  }

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return maskArray(value, depth, maxDepth, seen);
    }

    if (value instanceof Error) {
      return maskError(value, depth, maxDepth, seen);
    }

    if (value instanceof Map) {
      return maskMap(value, depth, maxDepth, seen);
    }

    if (value instanceof Set) {
      return maskSet(value, depth, maxDepth, seen);
    }

    if (value instanceof URLSearchParams) {
      return maskUrlSearchParams(value);
    }

    return maskPlainObject(value, depth, maxDepth, seen);
  } finally {
    seen.delete(value);
  }
}

/**
 * Recursively sanitizes an arbitrary value by masking sensitive keys, secret string patterns,
 * errors, collections, circular references (`[Circular]`), deep structures (`[MaxDepth]`),
 * and throwing getters (`[Unreadable]`).
 *
 * @param value - Arbitrary value to sanitize.
 * @param maxDepth - Maximum recursion depth before returning `'[MaxDepth]'` (defaults to `10`).
 * @returns Sanitized representation safe for logging and diagnostics.
 */
export function maskSensitiveData(
  value: unknown,
  maxDepth: number = DEFAULT_MAX_DEPTH
): unknown {
  const effectiveMaxDepth = Number.isNaN(maxDepth) ? DEFAULT_MAX_DEPTH : maxDepth;
  return maskValueRecursive(value, 0, effectiveMaxDepth, new WeakSet<object>());
}

/**
 * Sanitizes a key-value record by masking any entry whose key matches {@link isSensitiveKey}
 * and recursively sanitizing remaining values.
 *
 * @param record - Input record to sanitize, or `undefined`.
 * @returns A new sanitized plain record (`{}` when input is `undefined`).
 */
export function sanitizeRecord(
  record: Readonly<Record<string, unknown>> | undefined
): Record<string, unknown> {
  if (record === undefined || record === null) {
    return {};
  }

  const seen = new WeakSet<object>();
  seen.add(record);
  try {
    const sanitized = maskPlainObject(record, 0, DEFAULT_MAX_DEPTH, seen);
    return typeof sanitized === 'string' ? {} : sanitized;
  } finally {
    seen.delete(record);
  }
}

/**
 * Sanitizes a URL string by masking any query parameters whose keys match {@link isSensitiveKey}
 * and redacting non-empty URL passwords. Falls back cleanly for relative or malformed URLs
 * without throwing.
 *
 * @param rawUrl - Raw URL or relative path string.
 * @returns Sanitized URL string with sensitive credentials and query parameters redacted.
 */
export function sanitizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);

    if (parsed.password !== '') {
      parsed.password = REDACTED_VALUE;
    }

    const uniqueKeys = Array.from(new Set(parsed.searchParams.keys()));
    for (const key of uniqueKeys) {
      if (isSensitiveKey(key)) {
        parsed.searchParams.set(key, REDACTED_VALUE);
      }
    }

    return parsed.toString();
  } catch {
    const maskedQuery = rawUrl.replace(
      FALLBACK_QUERY_PARAM_PATTERN,
      (match: string, prefix: string, rawKey: string): string => {
        let decodedKey = rawKey;
        try {
          decodedKey = decodeURIComponent(rawKey);
        } catch {
          // Keep rawKey when percent-encoding is malformed
        }

        if (isSensitiveKey(rawKey) || isSensitiveKey(decodedKey)) {
          return `${prefix}${rawKey}=${REDACTED_VALUE}`;
        }
        return match;
      }
    );

    return maskStringSecrets(maskedQuery);
  }
}
