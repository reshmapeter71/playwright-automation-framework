import { errors } from '@playwright/test';
import { maskSensitiveData, maskStringSecrets } from '@utils/sanitization';
import {
  FeatureBugCode,
  ScriptErrorCode,
  type ErrorCategory,
  type ErrorCode,
  type ErrorContext,
  type FrameworkErrorOptions,
  type SerializedFrameworkError,
} from './error.types';
import { FeatureBugError } from './featureBugError';
import { FrameworkError } from './frameworkError';
import { ScriptError } from './scriptError';

const UNREADABLE_ERROR_MESSAGE = '[Unreadable error message]' as const;
const UNSTRINGIFIABLE_VALUE_MESSAGE = '[Unstringifiable thrown value]' as const;

const ASSERTION_MESSAGE_PATTERNS: readonly RegExp[] = [
  /\bexpect\([^)]*\)\./i,
  /Timed out \d+ms waiting for expect\(/i,
  /^AssertionError\b/i,
];

const NAVIGATION_TIMEOUT_PATTERN =
  /waiting for navigation|page\.goto|frame\.goto|navigating to/i;

const SCRIPT_ERROR_MESSAGE_RULES: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly code: ScriptErrorCode;
}> = [
  {
    pattern: /strict mode violation/i,
    code: ScriptErrorCode.STRICT_MODE_VIOLATION,
  },
  {
    pattern:
      /Target page, context or browser has been closed|Target closed|Session closed/i,
    code: ScriptErrorCode.PAGE_CLOSED,
  },
  {
    pattern:
      /waiting for locator\(|locator\.|element is not attached|intercepts pointer events/i,
    code: ScriptErrorCode.ACTION_EXECUTION_FAILED,
  },
];

/**
 * Optional diagnostic metadata merged into errors produced by {@link classifyError}
 * and {@link getErrorClassification}.
 */
export interface ClassifyErrorOptions {
  /** Structured contextual metadata attached to the classified error. */
  readonly context?: ErrorContext;
  /** Ordered human-readable steps to reproduce the failure. */
  readonly reproductionSteps?: readonly string[];
  /** Additional diagnostic details merged into the classified error. */
  readonly details?: Record<string, unknown>;
}

/**
 * Normalized classification outcome returned by {@link getErrorClassification}.
 */
export interface ErrorClassificationResult {
  /** Classified framework error instance (`ScriptError` or `FeatureBugError`). */
  readonly error: FrameworkError;
  /** Top-level error classification category. */
  readonly category: ErrorCategory;
  /** Human-readable category label for reporting. */
  readonly categoryLabel: 'Script Error' | 'Feature Bug';
  /** Machine-readable error code within the taxonomy. */
  readonly code: ErrorCode;
  /** Sanitized, JSON-serializable snapshot of the classified error. */
  readonly serialized: SerializedFrameworkError;
}

/**
 * Safely reads the `name` property from an `Error` instance.
 */
function safeReadErrorName(error: Error): string {
  try {
    const name = error.name;
    return typeof name === 'string' ? name : 'Error';
  } catch {
    return 'Error';
  }
}

/**
 * Safely reads the `message` property from an `Error` instance.
 */
function safeReadErrorMessage(error: Error): string {
  try {
    const message = error.message;
    if (typeof message === 'string') {
      return message;
    }
    return message === undefined || message === null ? '' : String(message);
  } catch {
    return UNREADABLE_ERROR_MESSAGE;
  }
}

/**
 * Safely converts an arbitrary non-`Error` thrown value into a secret-masked string message.
 */
function safeStringifyThrownValue(value: unknown): string {
  try {
    return maskStringSecrets(String(value));
  } catch {
    return UNSTRINGIFIABLE_VALUE_MESSAGE;
  }
}

/**
 * Checks whether an `Error` carries an object-valued `matcherResult` property
 * characteristic of Playwright/Jest assertion failures.
 */
function hasMatcherResultObject(error: Error): boolean {
  try {
    if (!('matcherResult' in error)) {
      return false;
    }
    const matcherResult = (error as Error & { matcherResult?: unknown })
      .matcherResult;
    return matcherResult !== null && typeof matcherResult === 'object';
  } catch {
    return false;
  }
}

/**
 * Checks whether an `Error` carries Node's `ERR_ASSERTION` code property.
 */
function hasAssertionCode(error: Error): boolean {
  try {
    return (
      'code' in error &&
      (error as Error & { code?: unknown }).code === 'ERR_ASSERTION'
    );
  } catch {
    return false;
  }
}

/**
 * Determines whether a raw `Error` represents a test assertion failure (`FeatureBugError`).
 */
function isAssertionError(
  error: Error,
  errorName: string,
  message: string
): boolean {
  if (hasMatcherResultObject(error)) {
    return true;
  }

  if (errorName === 'AssertionError' || hasAssertionCode(error)) {
    return true;
  }

  return ASSERTION_MESSAGE_PATTERNS.some((pattern) => pattern.test(message));
}

/**
 * Determines whether an `Error` is a Playwright `TimeoutError` instance or named `'TimeoutError'`.
 */
function isTimeoutError(error: Error, errorName: string): boolean {
  return error instanceof errors.TimeoutError || errorName === 'TimeoutError';
}

/**
 * Maps known Playwright timeout, strict-mode, closed-target, and action errors
 * to a specific {@link ScriptErrorCode}, or returns `null` if unmatched.
 */
function resolveScriptErrorCode(
  error: Error,
  errorName: string,
  message: string
): ScriptErrorCode | null {
  if (isTimeoutError(error, errorName)) {
    return NAVIGATION_TIMEOUT_PATTERN.test(message)
      ? ScriptErrorCode.NAVIGATION_TIMEOUT
      : ScriptErrorCode.LOCATOR_TIMEOUT;
  }

  for (const rule of SCRIPT_ERROR_MESSAGE_RULES) {
    if (rule.pattern.test(message)) {
      return rule.code;
    }
  }

  return null;
}

/**
 * Builds {@link FrameworkErrorOptions} from classification results and optional caller metadata.
 */
function buildClassificationOptions<TCode extends ErrorCode>(
  code: TCode,
  cause: unknown,
  options?: ClassifyErrorOptions,
  extraDetails?: Record<string, unknown>
): FrameworkErrorOptions<TCode> {
  const mergedDetails =
    extraDetails !== undefined
      ? { ...options?.details, ...extraDetails }
      : options?.details;

  return {
    code,
    cause,
    ...(options?.context !== undefined ? { context: options.context } : {}),
    ...(options?.reproductionSteps !== undefined
      ? { reproductionSteps: options.reproductionSteps }
      : {}),
    ...(mergedDetails !== undefined ? { details: mergedDetails } : {}),
  };
}

/**
 * Type guard checking whether an unknown value is a {@link FrameworkError} instance.
 *
 * @param error - Unknown value or thrown error to test.
 * @returns `true` if `error` is an instance of {@link FrameworkError}.
 */
export function isFrameworkError(error: unknown): error is FrameworkError {
  return error instanceof FrameworkError;
}

/**
 * Type guard checking whether an unknown value is a {@link ScriptError} instance.
 *
 * @param error - Unknown value or thrown error to test.
 * @returns `true` if `error` is an instance of {@link ScriptError}.
 */
export function isScriptError(error: unknown): error is ScriptError {
  return error instanceof ScriptError;
}

/**
 * Type guard checking whether an unknown value is a {@link FeatureBugError} instance.
 *
 * @param error - Unknown value or thrown error to test.
 * @returns `true` if `error` is an instance of {@link FeatureBugError}.
 */
export function isFeatureBugError(error: unknown): error is FeatureBugError {
  return error instanceof FeatureBugError;
}

/**
 * Classifies an unknown thrown value into a structured {@link FrameworkError}
 * (`ScriptError` or `FeatureBugError`), returning existing `FrameworkError` instances unchanged.
 *
 * Assertion errors are checked before Playwright timeout and locator rules so assertion timeouts
 * are triaged as {@link FeatureBugError} (`ASSERTION_FAILED`) rather than script timeouts.
 *
 * @param error - Caught error or arbitrary thrown value.
 * @param options - Optional context, reproduction steps, and extra details for newly wrapped errors.
 * @returns Classified {@link FrameworkError} instance.
 */
export function classifyError(
  error: unknown,
  options?: ClassifyErrorOptions
): FrameworkError {
  if (isFrameworkError(error)) {
    return error;
  }

  if (error instanceof Error) {
    const errorName = safeReadErrorName(error);
    const message = safeReadErrorMessage(error);

    if (isAssertionError(error, errorName, message)) {
      return new FeatureBugError(
        message,
        buildClassificationOptions(
          FeatureBugCode.ASSERTION_FAILED,
          error,
          options
        )
      );
    }

    const matchedScriptCode = resolveScriptErrorCode(
      error,
      errorName,
      message
    );
    if (matchedScriptCode !== null) {
      return new ScriptError(
        message,
        buildClassificationOptions(matchedScriptCode, error, options)
      );
    }

    return new ScriptError(
      message,
      buildClassificationOptions(
        ScriptErrorCode.UNKNOWN_SCRIPT_ERROR,
        error,
        options,
        { originalErrorName: errorName }
      )
    );
  }

  const message = safeStringifyThrownValue(error);
  return new ScriptError(
    message,
    buildClassificationOptions(
      ScriptErrorCode.UNKNOWN_SCRIPT_ERROR,
      error,
      options,
      { rawThrownValue: maskSensitiveData(error) }
    )
  );
}

/**
 * Pure classification helper that classifies an unknown error and returns its normalized
 * category, report label, code, and sanitized JSON serialization snapshot.
 *
 * @param error - Caught error or arbitrary thrown value.
 * @param options - Optional context, reproduction steps, and extra details for newly wrapped errors.
 * @returns Structured {@link ErrorClassificationResult} summary.
 */
export function getErrorClassification(
  error: unknown,
  options?: ClassifyErrorOptions
): ErrorClassificationResult {
  const classified = classifyError(error, options);

  return {
    error: classified,
    category: classified.category,
    categoryLabel: classified.categoryLabel,
    code: classified.code,
    serialized: classified.toJSON(),
  };
}
