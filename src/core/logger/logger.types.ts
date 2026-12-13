/**
 * Ordered log levels supported by the framework logger, from most verbose to silent.
 */
export const LOG_LEVELS = ['debug', 'info', 'warn', 'error', 'silent'] as const;

/**
 * Valid log level identifiers, including `'silent'` to suppress all output.
 */
export type LogLevel = (typeof LOG_LEVELS)[number];

/**
 * Log levels that produce active log records (excludes `'silent'`).
 */
export type ActiveLogLevel = Exclude<LogLevel, 'silent'>;

/**
 * Numeric priority mapping for comparing configured and emitted log levels.
 */
export const LOG_LEVEL_PRIORITY: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 50,
};

/**
 * Standard framework subsystem scopes for structured logging.
 */
export type KnownLogScope =
  | 'UI'
  | 'API'
  | 'WS'
  | 'CONFIG'
  | 'TEST'
  | 'DATA'
  | 'FIXTURE'
  | 'FRAMEWORK';

/**
 * Log scope accepting known framework scopes while preserving custom scope strings.
 */
export type LogScope = KnownLogScope | (string & {});

/**
 * Structured key-value metadata attached to a log record.
 */
export type LogMetadata = Record<string, unknown>;

/**
 * Optional Playwright execution context associated with a logger or log call.
 */
export interface LoggerTestContext {
  /** Unique test identifier for correlating logs across steps. */
  readonly testId?: string;
  /** Zero-based Playwright worker index executing the test. */
  readonly workerIndex?: number;
}

/**
 * Immutable structured record produced for each emitted log event.
 */
export interface LogEntry {
  /** ISO-8601 UTC timestamp when the log event was recorded. */
  readonly timestamp: string;
  /** Active severity level of the log record. */
  readonly level: ActiveLogLevel;
  /** Logical subsystem scope originating the log record. */
  readonly scope: LogScope;
  /** Human-readable log message. */
  readonly message: string;
  /** Optional structured metadata attached to the entry. */
  readonly metadata?: LogMetadata;
  /** Optional elapsed operation duration in milliseconds. */
  readonly durationMs?: number;
  /** Optional test identifier inherited from logger or call context. */
  readonly testId?: string;
  /** Optional worker index inherited from logger or call context. */
  readonly workerIndex?: number;
}

/**
 * Per-call overrides passed to individual logging methods.
 */
export interface LogCallOptions {
  /** Scope override for this log entry. */
  scope?: LogScope;
  /** Structured metadata payload for this log entry. */
  metadata?: LogMetadata;
  /** Elapsed operation duration in milliseconds. */
  durationMs?: number;
  /** Test context overrides merged with the logger's bound context. */
  testContext?: LoggerTestContext;
}

/**
 * Configuration options for constructing a logger instance.
 */
export interface LoggerOptions {
  /** Minimum severity level to emit. */
  level?: LogLevel;
  /** Default scope bound to the logger instance. */
  scope?: LogScope;
  /** Default test execution context bound to the logger instance. */
  testContext?: LoggerTestContext;
  /** Maximum number of entries retained in the in-memory ring buffer. */
  maxBufferEntries?: number;
  /** Whether formatted logs are written to console output streams. */
  enableConsole?: boolean;
  /** Optional custom sink invoked for each emitted log entry. */
  sink?: (entry: LogEntry, formatted: string) => void;
}

/**
 * Public contract for framework structured logger instances.
 */
export interface ILogger {
  /**
   * Returns the active minimum log level threshold.
   *
   * @returns Active minimum {@link LogLevel} threshold.
   */
  getLevel(): LogLevel;

  /**
   * Updates the minimum log level threshold at runtime.
   *
   * @param level - New minimum log level to enforce.
   */
  setLevel(level: LogLevel): void;

  /**
   * Determines whether records at the specified level will be emitted.
   *
   * @param level - Candidate active log level to evaluate.
   * @returns `true` if records at `level` will be emitted.
   */
  isLevelEnabled(level: ActiveLogLevel): boolean;

  /**
   * Emits a `'debug'`-level log entry.
   *
   * @param message - Human-readable log message.
   * @param options - Optional per-call scope, metadata, duration, and test context overrides.
   */
  debug(message: string, options?: LogCallOptions): void;

  /**
   * Emits an `'info'`-level log entry.
   *
   * @param message - Human-readable log message.
   * @param options - Optional per-call scope, metadata, duration, and test context overrides.
   */
  info(message: string, options?: LogCallOptions): void;

  /**
   * Emits a `'warn'`-level log entry.
   *
   * @param message - Human-readable log message.
   * @param options - Optional per-call scope, metadata, duration, and test context overrides.
   */
  warn(message: string, options?: LogCallOptions): void;

  /**
   * Emits an `'error'`-level log entry.
   *
   * @param message - Human-readable log message.
   * @param options - Optional per-call scope, metadata, duration, and test context overrides.
   */
  error(message: string, options?: LogCallOptions): void;

  /**
   * Emits a log entry at an explicit active severity level.
   *
   * @param level - Active severity level for the log entry.
   * @param message - Human-readable log message.
   * @param options - Optional per-call scope, metadata, duration, and test context overrides.
   */
  log(level: ActiveLogLevel, message: string, options?: LogCallOptions): void;

  /**
   * Creates a scoped child logger inheriting configuration and merging test context.
   *
   * @param scope - Scope assigned to the child logger.
   * @param testContext - Optional test context merged with the parent context.
   * @returns Scoped child {@link ILogger} instance.
   */
  child(scope: LogScope, testContext?: LoggerTestContext): ILogger;

  /**
   * Returns a read-only snapshot of buffered log entries.
   *
   * @returns Read-only snapshot of buffered {@link LogEntry} records.
   */
  getEntries(): readonly LogEntry[];

  /**
   * Clears all buffered log entries.
   */
  clearEntries(): void;
}
