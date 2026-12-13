import os from 'os';

/**
 * Normalizes a protocol string to lowercase with a trailing colon (e.g., `'http'` -> `'http:'`).
 */
function normalizeProtocol(protocol: string): string {
  const cleaned = protocol.trim().toLowerCase();
  return cleaned.endsWith(':') ? cleaned : `${cleaned}:`;
}

/**
 * Serializes a parsed WHATWG URL without trailing slash inconsistency on host-based URLs.
 */
function normalizeParsedUrl(parsed: URL): string {
  if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  }

  const serialized = parsed.toString();
  if (
    parsed.host !== '' &&
    parsed.pathname === '/' &&
    parsed.search === '' &&
    parsed.hash === ''
  ) {
    return serialized.endsWith('/') ? serialized.slice(0, -1) : serialized;
  }

  return serialized;
}

/**
 * Shared integer parser enforcing base-10 digits, safe integer bounds, and a minimum value.
 */
function parseBoundedInt(
  rawValue: string | undefined,
  fallback: number,
  varName: string,
  minValue: 0 | 1
): number {
  const trimmed = rawValue?.trim();
  if (trimmed === undefined || trimmed === '') {
    return fallback;
  }

  const requirement =
    minValue === 1 ? 'positive integer (>= 1)' : 'non-negative integer (>= 0)';

  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid integer value "${rawValue}" for environment variable ${varName}: expected a ${requirement}.`
    );
  }

  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < minValue) {
    throw new Error(
      `Invalid integer value "${rawValue}" for environment variable ${varName}: expected a safe ${requirement}.`
    );
  }

  return parsed;
}

/**
 * Determines whether execution is running in a CI environment.
 *
 * @param rawValue - Raw string value from `process.env.CI`.
 * @returns `true` when trimmed lowercase value is non-empty and not `'false'` or `'0'`.
 */
export function isCIEnvironment(rawValue: string | undefined): boolean {
  const normalized = rawValue?.trim().toLowerCase() ?? '';
  return normalized !== '' && normalized !== 'false' && normalized !== '0';
}

/**
 * Parses an optional boolean environment variable value.
 *
 * @param rawValue - Raw string value from `process.env`.
 * @param fallback - Default value returned when `rawValue` is undefined or blank.
 * @param varName - Environment variable name included in validation errors.
 * @returns Parsed boolean value or `fallback`.
 * @throws {Error} When `rawValue` is non-blank and not `'true'`, `'false'`, `'1'`, or `'0'` (case-insensitive).
 */
export function parseBoolean(
  rawValue: string | undefined,
  fallback: boolean,
  varName: string
): boolean {
  const normalized = rawValue?.trim().toLowerCase();
  if (normalized === undefined || normalized === '') {
    return fallback;
  }

  if (normalized === 'true' || normalized === '1') {
    return true;
  }

  if (normalized === 'false' || normalized === '0') {
    return false;
  }

  throw new Error(
    `Invalid boolean value "${rawValue}" for environment variable ${varName}: expected "true", "false", "1", or "0".`
  );
}

/**
 * Parses an optional positive integer (`>= 1`) environment variable value.
 *
 * @param rawValue - Raw string value from `process.env`.
 * @param fallback - Default value returned when `rawValue` is undefined or blank.
 * @param varName - Environment variable name included in validation errors.
 * @returns Validated safe positive integer or `fallback`.
 * @throws {Error} When `rawValue` is non-blank and not a safe positive integer (`>= 1`).
 */
export function parsePositiveInt(
  rawValue: string | undefined,
  fallback: number,
  varName: string
): number {
  return parseBoundedInt(rawValue, fallback, varName, 1);
}

/**
 * Parses an optional non-negative integer (`>= 0`) environment variable value.
 *
 * @param rawValue - Raw string value from `process.env`.
 * @param fallback - Default value returned when `rawValue` is undefined or blank.
 * @param varName - Environment variable name included in validation errors.
 * @returns Validated safe non-negative integer or `fallback`.
 * @throws {Error} When `rawValue` is non-blank and not a safe non-negative integer (`>= 0`).
 */
export function parseNonNegativeInt(
  rawValue: string | undefined,
  fallback: number,
  varName: string
): number {
  return parseBoundedInt(rawValue, fallback, varName, 0);
}

/**
 * Parses and validates an optional URL environment variable value.
 *
 * @param rawValue - Raw string value from `process.env`.
 * @param fallback - Default URL returned when `rawValue` is undefined or blank.
 * @param varName - Environment variable name included in validation errors.
 * @param allowedProtocols - Optional list of permitted URL protocols (e.g., `['http', 'https']` or `['http:', 'https:']`).
 * @returns Normalized URL string without trailing slash inconsistency, or `fallback`.
 * @throws {Error} When `rawValue` is not a valid URL or uses a disallowed protocol.
 */
export function parseUrl(
  rawValue: string | undefined,
  fallback: string,
  varName: string,
  allowedProtocols?: readonly string[]
): string {
  const trimmed = rawValue?.trim();
  if (trimmed === undefined || trimmed === '') {
    return fallback;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Invalid URL "${rawValue}" for environment variable ${varName}: ${reason}`
    );
  }

  if (allowedProtocols !== undefined) {
    const normalizedAllowed = allowedProtocols.map(normalizeProtocol);
    if (!normalizedAllowed.includes(parsed.protocol)) {
      throw new Error(
        `Invalid URL protocol "${parsed.protocol}" for environment variable ${varName} ("${rawValue}"): expected one of [${normalizedAllowed.join(', ')}].`
      );
    }
  }

  return normalizeParsedUrl(parsed);
}

/**
 * Parses an optional enum-like string environment variable case-insensitively.
 *
 * @typeParam T - Union of canonical string literal values.
 * @param rawValue - Raw string value from `process.env`.
 * @param allowedValues - Canonical allowed string members.
 * @param fallback - Default member returned when `rawValue` is undefined or blank.
 * @param varName - Environment variable name included in validation errors.
 * @returns Canonical member from `allowedValues` or `fallback`.
 * @throws {Error} When `rawValue` is non-blank and does not match any value in `allowedValues`.
 */
export function parseEnum<T extends string>(
  rawValue: string | undefined,
  allowedValues: readonly T[],
  fallback: T,
  varName: string
): T {
  const trimmed = rawValue?.trim();
  if (trimmed === undefined || trimmed === '') {
    return fallback;
  }

  const normalized = trimmed.toLowerCase();
  const matched = allowedValues.find(
    (candidate) => candidate.toLowerCase() === normalized
  );
  if (matched !== undefined) {
    return matched;
  }

  throw new Error(
    `Invalid value "${rawValue}" for environment variable ${varName}: expected one of [${allowedValues.join(', ')}].`
  );
}

/**
 * Reads a required environment variable, ensuring it is defined and non-blank.
 *
 * @param env - Environment variable map (e.g., `process.env`).
 * @param varName - Required environment variable name.
 * @returns Trimmed non-empty string value.
 * @throws {Error} When the environment variable is undefined or blank after trimming.
 */
export function requireEnv(env: NodeJS.ProcessEnv, varName: string): string {
  const rawValue = env[varName];
  const trimmed = rawValue?.trim();

  if (trimmed === undefined || trimmed === '') {
    throw new Error(
      `Missing required environment variable ${varName}: expected a non-empty value.`
    );
  }

  return trimmed;
}

/**
 * Resolves the Playwright worker count from an explicit override or available CPU cores.
 *
 * @param rawWorkers - Raw worker count override (typically `PW_WORKERS ?? WORKERS`).
 * @param isCI - Whether execution is running in a CI environment.
 * @returns Positive integer worker count (`>= 1`).
 * @throws {Error} When `rawWorkers` is non-blank and not a safe positive integer (`>= 1`).
 */
export function resolveWorkerCount(
  rawWorkers: string | undefined,
  isCI: boolean
): number {
  const trimmed = rawWorkers?.trim();
  if (trimmed !== undefined && trimmed !== '') {
    return parsePositiveInt(rawWorkers, 1, 'PW_WORKERS/WORKERS');
  }

  // Logical cores include SMT/hyper-threads; each worker drives a full browser, so one worker per
  // logical core oversubscribes the machine and causes timeouts (notably Firefox/WebKit). Half the
  // logical cores (roughly the physical core count) matches Playwright's own default and was faster
  // than 100% in local benchmarking. Override with PW_WORKERS when you know better.
  const logicalCores = Math.max(1, os.availableParallelism?.() ?? os.cpus().length);
  const cpuCores = Math.max(1, Math.floor(logicalCores / 2));
  return isCI ? Math.min(cpuCores, 2) : cpuCores;
}
