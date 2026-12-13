import {
  maskSensitiveData,
  maskStringSecrets,
  sanitizeRecord,
} from '@utils/sanitization';
import {
  FeatureBugCode,
  REPORT_CATEGORY_LABELS,
  ScriptErrorCode,
  type ErrorCategory,
  type ErrorCode,
  type ErrorContext,
  type FrameworkErrorOptions,
  type ReportCategoryLabel,
  type SerializedCause,
  type SerializedErrorCause,
  type SerializedFrameworkError,
} from './error.types';

const CIRCULAR_VALUE = '[Circular]' as const;
const UNREADABLE_VALUE = '[Unreadable]' as const;

/**
 * Tracks active ancestor objects across nested `FrameworkError.toJSON()` cause serialization
 * so cyclic `FrameworkError` <-> `Error` cause chains are broken safely.
 */
let activeSerializationSeen: WeakSet<object> | null = null;

/**
 * Resolves the default error code for a given error category when no code is provided.
 */
function getDefaultCodeForCategory(category: ErrorCategory): ErrorCode {
  return category === 'SCRIPT_ERROR'
    ? ScriptErrorCode.UNKNOWN_SCRIPT_ERROR
    : FeatureBugCode.UNKNOWN_FEATURE_BUG;
}

/**
 * Resolves an optional timestamp override into a valid ISO-8601 UTC string.
 */
function resolveTimestamp(timestamp: string | undefined): string {
  if (timestamp !== undefined) {
    const trimmed = timestamp.trim();
    if (trimmed !== '') {
      const parsedMs = Date.parse(trimmed);
      if (!Number.isNaN(parsedMs)) {
        return new Date(parsedMs).toISOString();
      }
    }
  }
  return new Date().toISOString();
}

/**
 * Recursively freezes plain object/array graphs to enforce runtime immutability.
 */
function deepFreeze<T>(value: T, seen: WeakSet<object> = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }

  if (seen.has(value)) {
    return value;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item, seen);
    }
  } else {
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key], seen);
    }
  }

  return Object.freeze(value);
}

/**
 * Safely reads and optionally secret-masks a string field from an `Error` instance.
 */
function readErrorStringField(
  error: Error,
  field: 'name' | 'message' | 'stack',
  maskSecrets: boolean
): string | undefined {
  try {
    const value = error[field];
    if (typeof value !== 'string') {
      return undefined;
    }
    return maskSecrets ? maskStringSecrets(value) : value;
  } catch {
    return UNREADABLE_VALUE;
  }
}

/**
 * Serializes a standard `Error` cause into `{ name, message, stack?, cause? }` with cycle protection.
 */
function serializeErrorCause(
  error: Error,
  seen: WeakSet<object>
): SerializedErrorCause {
  seen.add(error);
  try {
    const name = readErrorStringField(error, 'name', false) ?? 'Error';
    const message = readErrorStringField(error, 'message', true) ?? '';
    const stack = readErrorStringField(error, 'stack', true);

    let serializedNestedCause: SerializedCause | undefined;
    try {
      const nestedCause = error.cause;
      if (nestedCause !== undefined) {
        serializedNestedCause = serializeCause(nestedCause, seen);
      }
    } catch {
      serializedNestedCause = UNREADABLE_VALUE;
    }

    return {
      name,
      message,
      ...(stack !== undefined ? { stack } : {}),
      ...(serializedNestedCause !== undefined
        ? { cause: serializedNestedCause }
        : {}),
    };
  } finally {
    seen.delete(error);
  }
}

/**
 * Recursively serializes and sanitizes any error `cause` value while guarding object cycles.
 */
function serializeCause(cause: unknown, seen: WeakSet<object>): SerializedCause {
  if (cause === null || typeof cause !== 'object') {
    return maskSensitiveData(cause) as SerializedCause;
  }

  if (seen.has(cause)) {
    return CIRCULAR_VALUE;
  }

  if (cause instanceof FrameworkError) {
    return cause.toJSON();
  }

  if (cause instanceof Error) {
    return serializeErrorCause(cause, seen);
  }

  return maskSensitiveData(cause) as SerializedCause;
}

/**
 * Base abstract error class for the Playwright automation framework taxonomy.
 *
 * Enforces category classification, secret sanitization across messages/metadata/causes,
 * immutable context/details/steps snapshots, and structured JSON/summary formatting.
 */
export abstract class FrameworkError extends Error {
  /** Machine-readable classification category (`'SCRIPT_ERROR'` or `'FEATURE_BUG'`). */
  readonly category: ErrorCategory;
  /** Human-readable category label used in reports and summaries. */
  readonly categoryLabel: ReportCategoryLabel;
  /** Specific machine-readable error code within the taxonomy. */
  readonly code: ErrorCode;
  /** ISO-8601 UTC timestamp captured when the error was instantiated. */
  readonly timestamp: string;
  /** Sanitized, deeply frozen contextual metadata attached to the failure. */
  readonly context: Readonly<ErrorContext>;
  /** Defensive, sanitized, frozen list of reproduction steps. */
  readonly reproductionSteps: readonly string[];
  /** Sanitized, deeply frozen diagnostic details payload. */
  readonly details: Readonly<Record<string, unknown>>;

  /**
   * Initializes a classified {@link FrameworkError} with sanitized message, metadata, and prototype chain.
   *
   * @param category - Error classification category assigned by the concrete subclass.
   * @param message - Human-readable failure description (embedded secrets are masked).
   * @param options - Optional error code, context, reproduction steps, details, cause, and timestamp.
   */
  protected constructor(
    category: ErrorCategory,
    message: string,
    options: FrameworkErrorOptions = {}
  ) {
    const resolvedOptions = options ?? {};
    super(
      maskStringSecrets(message),
      resolvedOptions.cause !== undefined
        ? { cause: resolvedOptions.cause }
        : undefined
    );

    this.name = new.target.name;
    Object.setPrototypeOf(this, new.target.prototype);
    Error.captureStackTrace?.(this, new.target);

    this.category = category;
    this.categoryLabel = REPORT_CATEGORY_LABELS[category];
    this.code = resolvedOptions.code ?? getDefaultCodeForCategory(category);
    this.timestamp = resolveTimestamp(resolvedOptions.timestamp);
    this.context = deepFreeze(sanitizeRecord(resolvedOptions.context));
    this.reproductionSteps = Object.freeze(
      (resolvedOptions.reproductionSteps ?? []).map((step) =>
        maskStringSecrets(typeof step === 'string' ? step : String(step))
      )
    );
    this.details = deepFreeze(sanitizeRecord(resolvedOptions.details));
  }

  /**
   * Serializes the error into a sanitized, JSON-safe snapshot including any nested `cause` chain.
   *
   * @returns Sanitized structured representation suitable for logs, reporters, and JSON output.
   */
  toJSON(): SerializedFrameworkError {
    const isRoot = activeSerializationSeen === null;
    const seen = activeSerializationSeen ?? new WeakSet<object>();
    if (isRoot) {
      activeSerializationSeen = seen;
    }

    if (seen.has(this)) {
      if (isRoot) {
        activeSerializationSeen = null;
      }
      return CIRCULAR_VALUE as unknown as SerializedFrameworkError;
    }

    seen.add(this);
    try {
      const maskedStack =
        typeof this.stack === 'string' ? maskStringSecrets(this.stack) : undefined;

      let serializedCause: SerializedCause | undefined;
      try {
        if (this.cause !== undefined) {
          serializedCause = serializeCause(this.cause, seen);
        }
      } catch {
        serializedCause = UNREADABLE_VALUE;
      }

      return {
        name: this.name,
        category: this.category,
        categoryLabel: this.categoryLabel,
        code: this.code,
        message: this.message,
        timestamp: this.timestamp,
        context: sanitizeRecord(this.context),
        reproductionSteps: [...this.reproductionSteps],
        details: sanitizeRecord(this.details),
        ...(maskedStack !== undefined ? { stack: maskedStack } : {}),
        ...(serializedCause !== undefined ? { cause: serializedCause } : {}),
      };
    } finally {
      seen.delete(this);
      if (isRoot) {
        activeSerializationSeen = null;
      }
    }
  }

  /**
   * Formats a concise human-readable summary containing category label, code, message,
   * timestamp, and numbered reproduction steps when available.
   *
   * @returns Multi-line formatted error summary string.
   */
  formatSummary(): string {
    const lines: string[] = [
      `[${this.categoryLabel} | ${this.code}] ${this.message}`,
      `Timestamp: ${this.timestamp}`,
    ];

    if (this.reproductionSteps.length > 0) {
      lines.push('Reproduction Steps:');
      this.reproductionSteps.forEach((step, index) => {
        lines.push(`  ${index + 1}. ${step}`);
      });
    }

    return lines.join('\n');
  }
}
