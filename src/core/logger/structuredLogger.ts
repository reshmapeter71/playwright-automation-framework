import {
  LOG_LEVELS,
  LOG_LEVEL_PRIORITY,
  type ActiveLogLevel,
  type ILogger,
  type LogCallOptions,
  type LogEntry,
  type LoggerOptions,
  type LoggerTestContext,
  type LogLevel,
  type LogScope,
} from './logger.types';
import { parseEnum, parseNonNegativeInt } from '@config/envPrimitives';
import { ScriptError } from '@core/errors/scriptError';
import { ScriptErrorCode } from '@core/errors/error.types';
import { maskStringSecrets, sanitizeRecord } from '@utils/sanitization';
import { safeJsonStringify } from '@utils/helpers';

const DEFAULT_LOG_LEVEL: LogLevel = 'info';
const DEFAULT_SCOPE: LogScope = 'FRAMEWORK';
const DEFAULT_MAX_BUFFER_ENTRIES = 1000;

const INTERNAL_STATE = Symbol('StructuredLoggerSharedState');

/**
 * Mutable state shared between a root {@link StructuredLogger} and all child loggers.
 */
interface LoggerSharedState {
  level: LogLevel;
  readonly entries: LogEntry[];
  readonly maxBufferEntries: number;
  readonly enableConsole: boolean;
  readonly sink: ((entry: LogEntry, formatted: string) => void) | undefined;
}

/**
 * Internal options extension used by {@link StructuredLogger.child} to share parent state.
 */
interface InternalLoggerOptions extends LoggerOptions {
  readonly [INTERNAL_STATE]?: LoggerSharedState;
}

/**
 * Resolves the root log level from `process.env.LOG_LEVEL`, wrapping invalid values in {@link ScriptError}.
 */
function resolveLogLevelFromEnv(rawValue: string | undefined): LogLevel {
  try {
    return parseEnum(rawValue, LOG_LEVELS, DEFAULT_LOG_LEVEL, 'LOG_LEVEL');
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ScriptError(reason, {
      code: ScriptErrorCode.CONFIG_INVALID,
      context: {
        variable: 'LOG_LEVEL',
      },
      cause: error,
    });
  }
}

/**
 * Validates an explicit {@link LogLevel} argument against {@link LOG_LEVELS}.
 */
function validateLogLevel(level: LogLevel): LogLevel {
  if ((LOG_LEVELS as readonly string[]).includes(level)) {
    return level;
  }

  throw new ScriptError(
    `Invalid log level "${String(level)}": expected one of [${LOG_LEVELS.join(', ')}].`,
    {
      code: ScriptErrorCode.CONFIG_INVALID,
      context: { level },
    }
  );
}

/**
 * Validates and resolves `maxBufferEntries` as a positive integer (`>= 1`).
 */
function resolveMaxBufferEntries(maxBufferEntries: number | undefined): number {
  const resolved = maxBufferEntries ?? DEFAULT_MAX_BUFFER_ENTRIES;
  if (!Number.isInteger(resolved) || resolved < 1) {
    throw new ScriptError(
      `Invalid maxBufferEntries (${resolved}): expected a positive integer >= 1.`,
      {
        code: ScriptErrorCode.CONFIG_INVALID,
        context: { maxBufferEntries: resolved },
      }
    );
  }
  return resolved;
}

/**
 * Parses an optional non-negative worker index from `TEST_WORKER_INDEX`, ignoring invalid values.
 */
function parseOptionalWorkerIndex(
  rawValue: string | undefined
): number | undefined {
  if (rawValue === undefined || rawValue.trim() === '') {
    return undefined;
  }

  try {
    return parseNonNegativeInt(rawValue, 0, 'TEST_WORKER_INDEX');
  } catch {
    return undefined;
  }
}

/**
 * Normalizes a non-empty scope string, falling back when blank or undefined.
 */
function resolveScope(scope: LogScope | undefined, fallback: LogScope): LogScope {
  const trimmed = scope?.trim();
  return trimmed !== undefined && trimmed !== '' ? trimmed : fallback;
}

/**
 * Normalizes and masks an optional test identifier, returning `undefined` when blank.
 */
function normalizeTestId(testId: string | undefined): string | undefined {
  const trimmed = testId?.trim();
  return trimmed !== undefined && trimmed !== ''
    ? maskStringSecrets(trimmed)
    : undefined;
}

/**
 * Validates an optional worker index as a safe non-negative integer.
 */
function normalizeWorkerIndex(workerIndex: number | undefined): number | undefined {
  if (
    workerIndex !== undefined &&
    Number.isSafeInteger(workerIndex) &&
    workerIndex >= 0
  ) {
    return workerIndex;
  }
  return undefined;
}

/**
 * Merges two {@link LoggerTestContext} objects without overwriting defined base fields with `undefined`.
 */
function mergeTestContext(
  base: LoggerTestContext,
  override?: LoggerTestContext
): LoggerTestContext {
  const testId =
    normalizeTestId(override?.testId) ?? normalizeTestId(base.testId);
  const workerIndex =
    normalizeWorkerIndex(override?.workerIndex) ??
    normalizeWorkerIndex(base.workerIndex);

  return {
    ...(testId !== undefined ? { testId } : {}),
    ...(workerIndex !== undefined ? { workerIndex } : {}),
  };
}

/**
 * Routes a formatted log line to the matching `console` severity method.
 */
function writeToConsole(level: ActiveLogLevel, formatted: string): void {
  switch (level) {
    case 'error':
      console.error(formatted);
      break;
    case 'warn':
      console.warn(formatted);
      break;
    case 'info':
      console.info(formatted);
      break;
    case 'debug':
      console.debug(formatted);
      break;
  }
}

/**
 * Formats a single {@link LogEntry} into a human-readable single-line log record.
 *
 * Format: `[<timestamp>] [<LEVEL>] [<scope>] [w:<workerIndex>] [test:<testId>] <message> (<durationMs>ms) <jsonMetadata>`
 * where optional segments are included only when present.
 *
 * @param entry - Structured log record to format.
 * @returns Formatted single-line log string.
 */
export function formatLogEntry(entry: LogEntry): string {
  const parts: string[] = [
    `[${entry.timestamp}]`,
    `[${entry.level.toUpperCase()}]`,
    `[${entry.scope}]`,
  ];

  if (entry.workerIndex !== undefined && Number.isFinite(entry.workerIndex)) {
    parts.push(`[w:${entry.workerIndex}]`);
  }

  if (entry.testId !== undefined && entry.testId.trim() !== '') {
    parts.push(`[test:${entry.testId}]`);
  }

  parts.push(entry.message);

  if (entry.durationMs !== undefined && Number.isFinite(entry.durationMs)) {
    parts.push(`(${entry.durationMs}ms)`);
  }

  if (entry.metadata !== undefined && Object.keys(entry.metadata).length > 0) {
    parts.push(safeJsonStringify(entry.metadata));
  }

  return parts.join(' ');
}

/**
 * Formats an ordered collection of {@link LogEntry} records as newline-delimited text.
 *
 * @param entries - Buffered or collected log entries to format.
 * @returns Multi-line formatted log text (`''` when `entries` is empty).
 */
export function formatLogEntriesAsText(entries: readonly LogEntry[]): string {
  return entries.map(formatLogEntry).join('\n');
}

/**
 * Structured, secret-sanitizing logger supporting scoped child loggers, shared in-memory
 * ring buffering, runtime level updates, console output, and custom log sinks.
 */
export class StructuredLogger implements ILogger {
  private readonly state: LoggerSharedState;
  private readonly scope: LogScope;
  private readonly testContext: LoggerTestContext;

  /**
   * Creates a new {@link StructuredLogger} instance.
   *
   * @param options - Optional log level, scope, test context, buffer cap, console toggle, and custom sink.
   * @throws {ScriptError} With code {@link ScriptErrorCode.CONFIG_INVALID} when `LOG_LEVEL`,
   *   `options.level`, or `options.maxBufferEntries` is invalid.
   */
  constructor(options: LoggerOptions = {}) {
    const resolvedOptions: InternalLoggerOptions = options ?? {};
    const sharedState = resolvedOptions[INTERNAL_STATE];

    if (sharedState !== undefined) {
      this.state = sharedState;
      this.scope = resolveScope(resolvedOptions.scope, DEFAULT_SCOPE);
      this.testContext = mergeTestContext({}, resolvedOptions.testContext);
      return;
    }

    const level =
      resolvedOptions.level !== undefined
        ? validateLogLevel(resolvedOptions.level)
        : resolveLogLevelFromEnv(process.env.LOG_LEVEL);

    const maxBufferEntries = resolveMaxBufferEntries(
      resolvedOptions.maxBufferEntries
    );
    const enableConsole = resolvedOptions.enableConsole !== false;
    const envWorkerIndex = parseOptionalWorkerIndex(
      process.env.TEST_WORKER_INDEX
    );

    this.state = {
      level,
      entries: [],
      maxBufferEntries,
      enableConsole,
      sink: resolvedOptions.sink,
    };
    this.scope = resolveScope(resolvedOptions.scope, DEFAULT_SCOPE);

    const baseContext: LoggerTestContext =
      envWorkerIndex !== undefined ? { workerIndex: envWorkerIndex } : {};
    this.testContext = mergeTestContext(
      baseContext,
      resolvedOptions.testContext
    );
  }

  /**
   * Returns the active minimum log level shared across this logger hierarchy.
   *
   * @returns Active minimum {@link LogLevel} threshold.
   */
  getLevel(): LogLevel {
    return this.state.level;
  }

  /**
   * Updates the minimum log level threshold at runtime for this logger and any shared children/parents.
   *
   * @param level - New minimum log level to enforce.
   * @throws {ScriptError} With code {@link ScriptErrorCode.CONFIG_INVALID} if `level` is not a valid {@link LogLevel}.
   */
  setLevel(level: LogLevel): void {
    this.state.level = validateLogLevel(level);
  }

  /**
   * Determines whether records at the specified active level will be emitted.
   *
   * @param level - Candidate active log level to evaluate.
   * @returns `true` if records at `level` will be emitted.
   */
  isLevelEnabled(level: ActiveLogLevel): boolean {
    return LOG_LEVEL_PRIORITY[level] >= LOG_LEVEL_PRIORITY[this.state.level];
  }

  /**
   * Emits a `'debug'`-level log entry.
   *
   * @param message - Human-readable log message (secrets are masked automatically).
   * @param options - Optional per-call scope, metadata, duration, and test context overrides.
   */
  debug(message: string, options?: LogCallOptions): void {
    this.log('debug', message, options);
  }

  /**
   * Emits an `'info'`-level log entry.
   *
   * @param message - Human-readable log message (secrets are masked automatically).
   * @param options - Optional per-call scope, metadata, duration, and test context overrides.
   */
  info(message: string, options?: LogCallOptions): void {
    this.log('info', message, options);
  }

  /**
   * Emits a `'warn'`-level log entry.
   *
   * @param message - Human-readable log message (secrets are masked automatically).
   * @param options - Optional per-call scope, metadata, duration, and test context overrides.
   */
  warn(message: string, options?: LogCallOptions): void {
    this.log('warn', message, options);
  }

  /**
   * Emits an `'error'`-level log entry.
   *
   * @param message - Human-readable log message (secrets are masked automatically).
   * @param options - Optional per-call scope, metadata, duration, and test context overrides.
   */
  error(message: string, options?: LogCallOptions): void {
    this.log('error', message, options);
  }

  /**
   * Emits a sanitized log entry at an explicit active severity level when enabled.
   *
   * @param level - Active severity level for the log entry.
   * @param message - Human-readable log message (secrets are masked automatically).
   * @param options - Optional per-call scope, metadata, duration, and test context overrides.
   */
  log(level: ActiveLogLevel, message: string, options?: LogCallOptions): void {
    if (!this.isLevelEnabled(level)) {
      return;
    }

    const effectiveScope = resolveScope(options?.scope, this.scope);
    const effectiveContext = mergeTestContext(
      this.testContext,
      options?.testContext
    );
    const sanitizedMessage = maskStringSecrets(message);
    const sanitizedMetadata =
      options?.metadata !== undefined
        ? sanitizeRecord(options.metadata)
        : undefined;
    const durationMs =
      options?.durationMs !== undefined && Number.isFinite(options.durationMs)
        ? options.durationMs
        : undefined;

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      scope: effectiveScope,
      message: sanitizedMessage,
      ...(sanitizedMetadata !== undefined
        ? { metadata: sanitizedMetadata }
        : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(effectiveContext.testId !== undefined
        ? { testId: effectiveContext.testId }
        : {}),
      ...(effectiveContext.workerIndex !== undefined
        ? { workerIndex: effectiveContext.workerIndex }
        : {}),
    };

    if (this.state.entries.length >= this.state.maxBufferEntries) {
      this.state.entries.shift();
    }
    this.state.entries.push(entry);

    const formatted = formatLogEntry(entry);

    if (this.state.enableConsole && this.state.level !== 'silent') {
      writeToConsole(level, formatted);
    }

    this.state.sink?.(entry, formatted);
  }

  /**
   * Creates a scoped child logger sharing the parent's level, buffer, and sink
   * while keeping scope and test context isolated from the parent.
   *
   * @param scope - Scope assigned to the child logger.
   * @param testContext - Optional test context merged with the parent context.
   * @returns Scoped child {@link ILogger} instance.
   */
  child(scope: LogScope, testContext?: LoggerTestContext): ILogger {
    const childOptions: InternalLoggerOptions = {
      scope: resolveScope(scope, this.scope),
      testContext: mergeTestContext(this.testContext, testContext),
      [INTERNAL_STATE]: this.state,
    };

    return new StructuredLogger(childOptions);
  }

  /**
   * Returns a defensive shallow copy of currently buffered log entries.
   *
   * @returns Read-only shallow copy of buffered {@link LogEntry} records.
   */
  getEntries(): readonly LogEntry[] {
    return [...this.state.entries];
  }

  /**
   * Clears all buffered log entries from the shared buffer.
   */
  clearEntries(): void {
    this.state.entries.length = 0;
  }
}

/**
 * Factory function creating a configured {@link ILogger} instance.
 *
 * @param options - Optional logger configuration overrides.
 * @returns Newly constructed {@link StructuredLogger} instance.
 * @throws {ScriptError} With code {@link ScriptErrorCode.CONFIG_INVALID} when `LOG_LEVEL`,
 *   `options.level`, or `options.maxBufferEntries` is invalid.
 */
export function createLogger(options?: LoggerOptions): ILogger {
  return new StructuredLogger(options);
}
