import * as dotenv from 'dotenv';
import path from 'path';
import { ScriptErrorCode } from '@core/errors/error.types';
import { ScriptError } from '@core/errors/scriptError';
import { LOG_LEVELS } from '@core/logger/logger.types';
import { deepFreeze } from '@utils/helpers';
import {
  TEST_ENVIRONMENTS,
  type LoadEnvConfigOptions,
  type RuntimeConfig,
} from './config.types';
import {
  isCIEnvironment,
  parseBoolean,
  parseEnum,
  parseNonNegativeInt,
  parsePositiveInt,
  parseUrl,
  resolveWorkerCount,
} from './envPrimitives';

let cachedConfig: RuntimeConfig | null = null;

/**
 * Parses and validates all runtime configuration fields from an environment map.
 */
function parseRuntimeConfig(env: NodeJS.ProcessEnv): RuntimeConfig {
  const isCI = isCIEnvironment(env.CI);
  const testEnv = parseEnum(env.TEST_ENV, TEST_ENVIRONMENTS, 'local', 'TEST_ENV');
  const baseUrl = parseUrl(
    env.BASE_URL,
    'http://localhost:3000',
    'BASE_URL',
    ['http:', 'https:']
  );
  const apiBaseUrl = parseUrl(
    env.API_BASE_URL,
    baseUrl,
    'API_BASE_URL',
    ['http:', 'https:']
  );
  const defaultWsUrl = baseUrl.replace(/^http(s?):/i, 'ws$1:');
  const wsBaseUrl = parseUrl(
    env.WS_BASE_URL,
    defaultWsUrl,
    'WS_BASE_URL',
    ['ws:', 'wss:']
  );
  const logLevel = parseEnum(env.LOG_LEVEL, LOG_LEVELS, 'info', 'LOG_LEVEL');
  const rawWorkers = env.PW_WORKERS?.trim() ? env.PW_WORKERS : env.WORKERS;
  const workers = resolveWorkerCount(rawWorkers, isCI);
  const headless = parseBoolean(env.HEADLESS, true, 'HEADLESS');
  const retries = parseNonNegativeInt(
    env.PW_RETRIES,
    isCI ? 2 : 0,
    'PW_RETRIES'
  );

  return {
    testEnv,
    baseUrl,
    apiBaseUrl,
    wsBaseUrl,
    logLevel,
    execution: {
      headless,
      workers,
      isCI,
      retries,
    },
    timeouts: {
      testMs: parsePositiveInt(env.TEST_TIMEOUT_MS, 30_000, 'TEST_TIMEOUT_MS'),
      expectMs: parsePositiveInt(env.EXPECT_TIMEOUT_MS, 5_000, 'EXPECT_TIMEOUT_MS'),
      actionMs: parsePositiveInt(env.ACTION_TIMEOUT_MS, 10_000, 'ACTION_TIMEOUT_MS'),
      navigationMs: parsePositiveInt(
        env.NAVIGATION_TIMEOUT_MS,
        15_000,
        'NAVIGATION_TIMEOUT_MS'
      ),
      apiMs: parsePositiveInt(env.API_TIMEOUT_MS, 15_000, 'API_TIMEOUT_MS'),
      wsMs: parsePositiveInt(env.WS_TIMEOUT_MS, 10_000, 'WS_TIMEOUT_MS'),
    },
  };
}

/**
 * Loads, validates, and deeply freezes runtime configuration from `.env` and environment variables.
 *
 * When reading from `process.env` (`options?.env === undefined`), returns the cached snapshot
 * unless `options?.forceReload` is `true`, and caches the newly resolved snapshot. When a custom
 * `options.env` map is provided, `.env` file loading and caching are bypassed.
 *
 * @param options - Optional environment source, `.env` path, and cache reload controls.
 * @returns Deeply frozen {@link RuntimeConfig} snapshot.
 * @throws {ScriptError} With code {@link ScriptErrorCode.CONFIG_INVALID} when any environment variable is invalid.
 */
export function loadEnvConfig(options?: LoadEnvConfigOptions): RuntimeConfig {
  const useProcessEnv = options?.env === undefined;
  if (useProcessEnv && !options?.forceReload && cachedConfig !== null) {
    return cachedConfig;
  }

  const shouldLoadEnvFile = useProcessEnv && options?.envFilePath !== false;
  const resolvedEnvFilePath = shouldLoadEnvFile
    ? typeof options?.envFilePath === 'string'
      ? options.envFilePath
      : path.resolve(process.cwd(), '.env')
    : options?.envFilePath === false
      ? false
      : undefined;

  const targetEnv = options?.env ?? process.env;
  let frozenConfig: RuntimeConfig;

  try {
    if (shouldLoadEnvFile && typeof resolvedEnvFilePath === 'string') {
      dotenv.config({ path: resolvedEnvFilePath, quiet: true });
    }

    frozenConfig = deepFreeze(parseRuntimeConfig(targetEnv));
  } catch (error: unknown) {
    const message =
      error instanceof Error && error.message.trim() !== ''
        ? error.message
        : 'Invalid runtime environment configuration.';

    throw new ScriptError(message, {
      code: ScriptErrorCode.CONFIG_INVALID,
      cause: error,
      context:
        resolvedEnvFilePath !== undefined
          ? { envFilePath: resolvedEnvFilePath }
          : {},
    });
  }

  if (useProcessEnv) {
    cachedConfig = frozenConfig;
  }

  return frozenConfig;
}

/**
 * Returns the cached runtime configuration, loading and caching it on first access.
 *
 * @returns Deeply frozen {@link RuntimeConfig} snapshot.
 * @throws {ScriptError} With code {@link ScriptErrorCode.CONFIG_INVALID} when configuration validation fails.
 */
export function getConfig(): RuntimeConfig {
  return loadEnvConfig();
}

/**
 * Clears the cached runtime configuration so the next {@link loadEnvConfig} or
 * {@link getConfig} call re-evaluates environment variables.
 */
export function resetConfigCache(): void {
  cachedConfig = null;
}
