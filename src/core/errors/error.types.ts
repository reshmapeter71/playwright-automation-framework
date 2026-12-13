/**
 * Ordered top-level error classification categories for test failure triage.
 */
export const ERROR_CATEGORIES = ['SCRIPT_ERROR', 'FEATURE_BUG'] as const;

/**
 * Union of supported error classification categories.
 */
export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];

/**
 * Human-readable category labels emitted in reports and error summaries.
 */
export type ReportCategoryLabel = 'Script Error' | 'Feature Bug';

/**
 * Mapping from internal error categories to human-readable report labels.
 */
export const REPORT_CATEGORY_LABELS: Readonly<
  Record<ErrorCategory, 'Script Error' | 'Feature Bug'>
> = Object.freeze({
  SCRIPT_ERROR: 'Script Error',
  FEATURE_BUG: 'Feature Bug',
});

/**
 * Machine-readable error codes identifying test-script, data, and configuration failures.
 */
export const ScriptErrorCode = Object.freeze({
  LOCATOR_TIMEOUT: 'LOCATOR_TIMEOUT',
  LOCATOR_NOT_FOUND: 'LOCATOR_NOT_FOUND',
  STRICT_MODE_VIOLATION: 'STRICT_MODE_VIOLATION',
  NAVIGATION_TIMEOUT: 'NAVIGATION_TIMEOUT',
  PAGE_CLOSED: 'PAGE_CLOSED',
  INVALID_TEST_DATA: 'INVALID_TEST_DATA',
  DATA_FILE_NOT_FOUND: 'DATA_FILE_NOT_FOUND',
  DATA_VALIDATION_FAILED: 'DATA_VALIDATION_FAILED',
  CONFIG_INVALID: 'CONFIG_INVALID',
  ENV_MISSING: 'ENV_MISSING',
  FRAMEWORK_MISCONFIGURATION: 'FRAMEWORK_MISCONFIGURATION',
  ACTION_EXECUTION_FAILED: 'ACTION_EXECUTION_FAILED',
  UNKNOWN_SCRIPT_ERROR: 'UNKNOWN_SCRIPT_ERROR',
} as const);

/**
 * Union of valid {@link ScriptErrorCode} string literal values.
 */
export type ScriptErrorCode =
  (typeof ScriptErrorCode)[keyof typeof ScriptErrorCode];

/**
 * Machine-readable error codes identifying application defects and protocol/contract failures.
 */
export const FeatureBugCode = Object.freeze({
  ASSERTION_FAILED: 'ASSERTION_FAILED',
  UNEXPECTED_HTTP_STATUS: 'UNEXPECTED_HTTP_STATUS',
  CONTRACT_MISMATCH: 'CONTRACT_MISMATCH',
  BROKEN_APPLICATION_STATE: 'BROKEN_APPLICATION_STATE',
  CONSOLE_OR_PAGE_ERROR: 'CONSOLE_OR_PAGE_ERROR',
  WEBSOCKET_PROTOCOL_ERROR: 'WEBSOCKET_PROTOCOL_ERROR',
  WEBSOCKET_UNEXPECTED_PAYLOAD: 'WEBSOCKET_UNEXPECTED_PAYLOAD',
  UNKNOWN_FEATURE_BUG: 'UNKNOWN_FEATURE_BUG',
} as const);

/**
 * Union of valid {@link FeatureBugCode} string literal values.
 */
export type FeatureBugCode =
  (typeof FeatureBugCode)[keyof typeof FeatureBugCode];

/**
 * Union of all framework error codes across script errors and feature bugs.
 */
export type ErrorCode = ScriptErrorCode | FeatureBugCode;

/**
 * Structured key-value diagnostic metadata attached to a framework error.
 */
export type ErrorContext = Record<string, unknown>;

/**
 * Construction options accepted by {@link FrameworkError} and its concrete subclasses.
 *
 * @typeParam TCode - Specific error code union allowed for the constructed error.
 */
export interface FrameworkErrorOptions<TCode extends ErrorCode = ErrorCode> {
  /** Machine-readable error code within the error taxonomy. */
  readonly code?: TCode;
  /** Structured contextual metadata (e.g., locator, URL, endpoint, testId). */
  readonly context?: Readonly<ErrorContext>;
  /** Ordered human-readable steps to reproduce the failure. */
  readonly reproductionSteps?: readonly string[];
  /** Additional sanitized diagnostic details attached to the error. */
  readonly details?: Readonly<Record<string, unknown>>;
  /** Underlying error or rejection value that caused this error. */
  readonly cause?: unknown;
  /** Optional ISO-8601 timestamp override (defaults to current UTC time). */
  readonly timestamp?: string;
}

/**
 * Serialized representation of a standard `Error` encountered in an error cause chain.
 */
export interface SerializedErrorCause {
  /** Error constructor or custom error name. */
  readonly name: string;
  /** Sanitized error message. */
  readonly message: string;
  /** Optional sanitized stack trace string. */
  readonly stack?: string;
  /** Optional recursively serialized nested cause. */
  readonly cause?: SerializedCause;
}

/**
 * JSON-safe representation of any value stored in an error `cause` chain.
 */
export type SerializedCause =
  | SerializedFrameworkError
  | SerializedErrorCause
  | Readonly<Record<string, unknown>>
  | readonly unknown[]
  | string
  | number
  | boolean
  | null;

/**
 * JSON-serializable, sanitized snapshot of a {@link FrameworkError} instance.
 */
export interface SerializedFrameworkError {
  /** Concrete error class name (e.g., `'ScriptError'`, `'FeatureBugError'`). */
  readonly name: string;
  /** Top-level error classification category. */
  readonly category: ErrorCategory;
  /** Human-readable category label for reporting. */
  readonly categoryLabel: ReportCategoryLabel;
  /** Machine-readable error code. */
  readonly code: ErrorCode;
  /** Sanitized human-readable error message. */
  readonly message: string;
  /** ISO-8601 UTC timestamp when the error was created. */
  readonly timestamp: string;
  /** Sanitized structured context metadata. */
  readonly context: Readonly<ErrorContext>;
  /** Ordered sanitized reproduction steps. */
  readonly reproductionSteps: readonly string[];
  /** Sanitized diagnostic details payload. */
  readonly details: Readonly<Record<string, unknown>>;
  /** Optional sanitized stack trace string. */
  readonly stack?: string;
  /** Optional sanitized and cycle-safe serialized cause. */
  readonly cause?: SerializedCause;
}
