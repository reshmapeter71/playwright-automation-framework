import type { LogLevel } from '@core/logger/logger.types';

/**
 * Supported target test execution environments.
 */
export const TEST_ENVIRONMENTS = ['local', 'qa', 'staging', 'prod'] as const;

/**
 * Union of supported target test environment identifiers.
 */
export type TestEnvironment = (typeof TEST_ENVIRONMENTS)[number];

/**
 * Immutable timeout settings (in milliseconds) across framework subsystems.
 */
export interface TimeoutConfig {
  /** Default Playwright per-test timeout in milliseconds. */
  readonly testMs: number;
  /** Default Playwright `expect` assertion timeout in milliseconds. */
  readonly expectMs: number;
  /** Default Playwright UI action timeout in milliseconds. */
  readonly actionMs: number;
  /** Default Playwright page navigation timeout in milliseconds. */
  readonly navigationMs: number;
  /** Default HTTP API request timeout in milliseconds. */
  readonly apiMs: number;
  /** Default WebSocket connection and message timeout in milliseconds. */
  readonly wsMs: number;
}

/**
 * Immutable Playwright runner execution settings.
 */
export interface ExecutionConfig {
  /** Whether browsers run in headless mode. */
  readonly headless: boolean;
  /** Number of parallel Playwright test workers. */
  readonly workers: number;
  /** Whether tests are executing inside a CI environment. */
  readonly isCI: boolean;
  /** Number of retries configured for failed tests. */
  readonly retries: number;
}

/**
 * Immutable validated runtime configuration snapshot for the automation framework.
 */
export interface RuntimeConfig {
  /** Active target environment identifier. */
  readonly testEnv: TestEnvironment;
  /** Normalized base URL for web UI pages. */
  readonly baseUrl: string;
  /** Normalized base URL for HTTP API requests. */
  readonly apiBaseUrl: string;
  /** Normalized base URL for WebSocket connections. */
  readonly wsBaseUrl: string;
  /** Minimum severity level emitted by the structured logger. */
  readonly logLevel: LogLevel;
  /** Playwright execution and parallelism settings. */
  readonly execution: ExecutionConfig;
  /** Subsystem timeout settings in milliseconds. */
  readonly timeouts: TimeoutConfig;
}

/**
 * Options controlling how {@link loadEnvConfig} resolves and caches runtime configuration.
 */
export interface LoadEnvConfigOptions {
  /**
   * Custom environment map to parse instead of `process.env`.
   * When provided, `.env` file loading and global cache read/write are bypassed.
   */
  readonly env?: NodeJS.ProcessEnv;
  /**
   * Custom `.env` file path to load, or `false` to disable `.env` file loading.
   * Defaults to `path.resolve(process.cwd(), '.env')` when `env` is omitted.
   */
  readonly envFilePath?: string | false;
  /**
   * Forces recomputation and refreshes the cached configuration when reading `process.env`.
   */
  readonly forceReload?: boolean;
}
