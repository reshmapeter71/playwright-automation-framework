import {
  FeatureBugCode,
  FeatureBugError,
  ScriptError,
  ScriptErrorCode,
  isFeatureBugError,
  isFrameworkError,
  isScriptError,
} from '@core/errors';
import type { DataSchemaValidator } from '@utils/dataLoader';
import { isPlainObject } from '@utils/helpers';
import {
  maskSensitiveData,
  maskStringSecrets,
  sanitizeRecord,
  sanitizeUrl,
} from '@utils/sanitization';
import type { ExpectedStatus, HttpMethod } from './api.types';

const MIN_HTTP_STATUS_CODE = 100;
const MAX_HTTP_STATUS_CODE = 599;
const MAX_RESPONSE_PREVIEW_LENGTH = 1000;
const TRUNCATION_ELLIPSIS = '...' as const;

const TRANSIENT_ERROR_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'ESOCKETTIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETRESET',
  'EPIPE',
  'ERR_NETWORK',
  'ERR_SOCKET_CLOSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);

const TRANSIENT_MESSAGE_PATTERNS: readonly RegExp[] = [
  /\btimeout\b/i,
  /\btimed out\b/i,
  /\b(ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|ESOCKETTIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ENETRESET|EPIPE|ERR_NETWORK|ERR_SOCKET_CLOSED|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|UND_ERR_SOCKET)\b/i,
  /network error/i,
  /fetch failed/i,
  /socket hang up/i,
  /connection reset/i,
  /connection refused/i,
  /connection closed/i,
  /connection aborted/i,
  /broken pipe/i,
  /getaddrinfo/i,
  /temporary failure in name resolution/i,
  /net::ERR_/i,
];

/**
 * Default HTTP status codes considered transient and eligible for retry.
 */
export const DEFAULT_TRANSIENT_HTTP_STATUSES = [
  408, 429, 500, 502, 503, 504,
] as const;

/**
 * Diagnostic metadata attached when asserting an HTTP response status code.
 */
export interface ExpectedStatusAssertionMeta {
  /** HTTP method executed for the request. */
  readonly method: HttpMethod;
  /** Target request URL (sanitized before attaching to error context). */
  readonly url: string;
  /** HTTP status reason phrase returned by the server. */
  readonly statusText: string;
  /** Raw response headers map (sanitized before attaching to error context). */
  readonly responseHeaders: Readonly<Record<string, string>>;
  /** Raw UTF-8 response body used to build a redacted, truncated preview. */
  readonly rawText: string;
}

/**
 * Diagnostic metadata attached when validating a parsed API response payload.
 */
export interface ApiResponseValidationMeta {
  /** HTTP method executed for the request. */
  readonly method: HttpMethod;
  /** Target request URL (sanitized before attaching to error context). */
  readonly url: string;
  /** HTTP status code returned with the payload being validated. */
  readonly status: number;
}

/**
 * Checks whether an unknown value is a valid HTTP status integer in `100..599`.
 */
function isValidHttpStatusCode(status: unknown): status is number {
  return (
    typeof status === 'number' &&
    Number.isInteger(status) &&
    status >= MIN_HTTP_STATUS_CODE &&
    status <= MAX_HTTP_STATUS_CODE
  );
}

/**
 * Checks whether an unknown value is a dense array whose every element is a string.
 */
function isStringArray(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) {
    return false;
  }

  for (let i = 0; i < value.length; i++) {
    const item: unknown = value[i];
    if (typeof item !== 'string') {
      return false;
    }
  }

  return true;
}

/**
 * Formats an {@link ExpectedStatus} rule into a concise human-readable summary string.
 */
function formatExpectedStatusSummary(expectedStatus?: ExpectedStatus): string {
  if (expectedStatus === undefined) {
    return '2xx (200-299)';
  }
  if (typeof expectedStatus === 'number') {
    return String(expectedStatus);
  }
  if (Array.isArray(expectedStatus)) {
    return `[${expectedStatus.join(', ')}]`;
  }
  if (typeof expectedStatus === 'function') {
    return 'custom predicate';
  }
  return String(expectedStatus);
}

/**
 * Truncates text to at most `maxLength` characters, appending an ellipsis when truncated.
 */
function truncatePreview(
  text: string,
  maxLength: number = MAX_RESPONSE_PREVIEW_LENGTH
): string {
  if (text.length <= maxLength) {
    return text;
  }
  if (maxLength <= TRUNCATION_ELLIPSIS.length) {
    return text.slice(0, maxLength);
  }
  return `${text.slice(0, maxLength - TRUNCATION_ELLIPSIS.length)}${TRUNCATION_ELLIPSIS}`;
}

/**
 * Masks secrets in a raw HTTP response body (recursively masking parsed JSON when valid)
 * and truncates the resulting preview to at most 1000 characters.
 */
function buildResponsePreview(rawText: string): string {
  if (typeof rawText !== 'string' || rawText === '') {
    return '';
  }

  let maskedText: string;
  try {
    const parsed: unknown = JSON.parse(rawText);
    const maskedData = maskSensitiveData(parsed);
    const serialized = JSON.stringify(maskedData);
    maskedText =
      serialized !== undefined ? serialized : maskStringSecrets(rawText);
  } catch {
    maskedText = maskStringSecrets(rawText);
  }

  return truncatePreview(maskedText, MAX_RESPONSE_PREVIEW_LENGTH);
}

/**
 * Extracts a secret-masked human-readable message from an unknown thrown value.
 */
function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return maskStringSecrets(error.message);
  }
  try {
    return maskStringSecrets(String(error));
  } catch {
    return 'Unknown error';
  }
}

/**
 * Safely reads a string property from an object without throwing on hostile getters.
 */
function safeReadStringProp(obj: object, prop: string): string | undefined {
  try {
    if (!(prop in obj)) {
      return undefined;
    }
    const value = (obj as Record<string, unknown>)[prop];
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Checks whether an unknown object represents an `AbortError` cancellation.
 */
function isAbortErrorObject(value: unknown): boolean {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  return safeReadStringProp(value, 'name') === 'AbortError';
}

/**
 * Inspects a non-framework `Error` (and its `cause` chain) for transient timeout or
 * network transport failures while explicitly excluding `AbortError` cancellations.
 */
function isTransientGenericError(
  error: Error,
  seen: WeakSet<object> = new WeakSet<object>()
): boolean {
  if (seen.has(error)) {
    return false;
  }
  seen.add(error);

  const errorName = safeReadStringProp(error, 'name') ?? 'Error';
  if (errorName === 'AbortError') {
    return false;
  }

  let cause: unknown;
  try {
    cause = 'cause' in error ? error.cause : undefined;
  } catch {
    cause = undefined;
  }

  if (isAbortErrorObject(cause)) {
    return false;
  }

  if (errorName === 'TimeoutError') {
    return true;
  }

  const errorCode = safeReadStringProp(error, 'code');
  if (
    errorCode !== undefined &&
    TRANSIENT_ERROR_CODES.has(errorCode.toUpperCase())
  ) {
    return true;
  }

  const message = safeReadStringProp(error, 'message') ?? '';
  if (
    message !== '' &&
    TRANSIENT_MESSAGE_PATTERNS.some((pattern) => pattern.test(message))
  ) {
    return true;
  }

  if (cause instanceof Error) {
    return isTransientGenericError(cause, seen);
  }

  if (cause !== null && typeof cause === 'object') {
    const causeCode = safeReadStringProp(cause, 'code');
    if (
      causeCode !== undefined &&
      TRANSIENT_ERROR_CODES.has(causeCode.toUpperCase())
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Validates an {@link ExpectedStatus} configuration rule before executing an API request.
 *
 * Allows `undefined` (default `2xx` rule) or predicate functions. Validates numeric
 * rules as integers in `100..599` and array rules as non-empty lists of integers in `100..599`.
 *
 * @param expectedStatus - Optional expected HTTP status code, list, or predicate.
 * @throws {ScriptError} With code {@link ScriptErrorCode.INVALID_TEST_DATA} when the rule is malformed.
 */
export function validateExpectedStatusRule(
  expectedStatus?: ExpectedStatus
): void {
  if (expectedStatus === undefined || typeof expectedStatus === 'function') {
    return;
  }

  if (typeof expectedStatus === 'number') {
    if (!isValidHttpStatusCode(expectedStatus)) {
      throw new ScriptError(
        `Invalid expectedStatus (${String(expectedStatus)}): expected an integer HTTP status code between ${MIN_HTTP_STATUS_CODE} and ${MAX_HTTP_STATUS_CODE}.`,
        {
          code: ScriptErrorCode.INVALID_TEST_DATA,
          context: { expectedStatus },
        }
      );
    }
    return;
  }

  if (Array.isArray(expectedStatus)) {
    if (expectedStatus.length === 0) {
      throw new ScriptError(
        'Invalid expectedStatus array: expected at least one HTTP status code.',
        {
          code: ScriptErrorCode.INVALID_TEST_DATA,
          context: { expectedStatus },
        }
      );
    }

    for (let i = 0; i < expectedStatus.length; i++) {
      const candidate: unknown = expectedStatus[i];
      if (!isValidHttpStatusCode(candidate)) {
        throw new ScriptError(
          `Invalid expectedStatus element at index ${i} (${String(candidate)}): expected an integer HTTP status code between ${MIN_HTTP_STATUS_CODE} and ${MAX_HTTP_STATUS_CODE}.`,
          {
            code: ScriptErrorCode.INVALID_TEST_DATA,
            context: { expectedStatus },
          }
        );
      }
    }
    return;
  }

  throw new ScriptError(
    'Invalid expectedStatus rule: expected a status code (100-599), a non-empty status code array, or a predicate function.',
    {
      code: ScriptErrorCode.INVALID_TEST_DATA,
      context: { expectedStatus },
    }
  );
}

/**
 * Evaluates whether an HTTP response status satisfies an {@link ExpectedStatus} rule.
 *
 * Defaults to `200..299` when `expectedStatus` is `undefined`.
 *
 * @param actualStatus - HTTP status code received from the server.
 * @param expectedStatus - Optional expected status code, list, or predicate.
 * @returns `true` if `actualStatus` satisfies `expectedStatus`.
 */
export function isStatusExpected(
  actualStatus: number,
  expectedStatus?: ExpectedStatus
): boolean {
  if (expectedStatus === undefined) {
    return actualStatus >= 200 && actualStatus < 300;
  }

  if (typeof expectedStatus === 'number') {
    return actualStatus === expectedStatus;
  }

  if (Array.isArray(expectedStatus)) {
    return expectedStatus.includes(actualStatus);
  }

  if (typeof expectedStatus === 'function') {
    return Boolean(expectedStatus(actualStatus));
  }

  return false;
}

/**
 * Asserts that an HTTP response status matches `expectedStatus`, throwing a sanitized
 * {@link FeatureBugError} with code {@link FeatureBugCode.UNEXPECTED_HTTP_STATUS} on mismatch.
 *
 * @param actualStatus - HTTP status code received from the server.
 * @param expectedStatus - Expected status rule (`undefined` defaults to `200..299`).
 * @param meta - Request and response metadata attached to error context and details.
 * @throws {FeatureBugError} With code {@link FeatureBugCode.UNEXPECTED_HTTP_STATUS} when status is unexpected.
 */
export function assertExpectedStatus(
  actualStatus: number,
  expectedStatus: ExpectedStatus | undefined,
  meta: ExpectedStatusAssertionMeta
): void {
  if (isStatusExpected(actualStatus, expectedStatus)) {
    return;
  }

  const expectedSummary = formatExpectedStatusSummary(expectedStatus);
  const sanitizedUrl = sanitizeUrl(meta.url);
  const sanitizedHeaders = sanitizeRecord(meta.responseHeaders);
  const responsePreview = buildResponsePreview(meta.rawText);
  const statusTextSuffix =
    typeof meta.statusText === 'string' && meta.statusText.trim() !== ''
      ? ` (${meta.statusText})`
      : '';

  throw new FeatureBugError(
    `Unexpected HTTP status ${actualStatus}${statusTextSuffix} for ${meta.method} ${sanitizedUrl}: expected ${expectedSummary}.`,
    {
      code: FeatureBugCode.UNEXPECTED_HTTP_STATUS,
      context: {
        method: meta.method,
        url: sanitizedUrl,
        expectedStatus: expectedSummary,
        actualStatus,
        statusText: meta.statusText,
        responseHeaders: sanitizedHeaders,
      },
      details: {
        responsePreview,
      },
    }
  );
}

/**
 * Validates a parsed API response payload using a {@link DataSchemaValidator} (`TypeGuard`
 * or `DataValidator`).
 *
 * Contract mismatches (validator returning `false`, structured `{ valid: false }`, or
 * throwing a non-framework error) are classified as {@link FeatureBugError} with code
 * {@link FeatureBugCode.CONTRACT_MISMATCH}. Malformed validator return shapes throw
 * {@link ScriptError} with code {@link ScriptErrorCode.DATA_VALIDATION_FAILED}, and
 * thrown {@link FrameworkError} instances are rethrown unchanged.
 *
 * @typeParam T - Expected validated payload type.
 * @param payload - Parsed response payload to validate.
 * @param validator - Type guard or structured validation function.
 * @param meta - Sanitized request/response metadata for error diagnostics.
 * @returns Validated payload typed as `T`.
 * @throws {FeatureBugError} With code {@link FeatureBugCode.CONTRACT_MISMATCH} when the response violates the contract.
 * @throws {ScriptError} With code {@link ScriptErrorCode.DATA_VALIDATION_FAILED} when the validator returns an invalid result shape.
 */
export function validateApiResponsePayload<T>(
  payload: unknown,
  validator: DataSchemaValidator<T>,
  meta: ApiResponseValidationMeta
): T {
  const sanitizedUrl = sanitizeUrl(meta.url);
  const baseContext = {
    method: meta.method,
    url: sanitizedUrl,
    status: meta.status,
  };

  if (typeof validator !== 'function') {
    throw new ScriptError(
      `Invalid API response validator for ${meta.method} ${sanitizedUrl} (status ${meta.status}): expected a validator function.`,
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        context: baseContext,
      }
    );
  }

  let validationOutput: unknown;
  try {
    validationOutput = validator(payload);
  } catch (error: unknown) {
    if (isFrameworkError(error)) {
      throw error;
    }

    const reason = getErrorMessage(error);
    throw new FeatureBugError(
      `API response payload failed contract validation for ${meta.method} ${sanitizedUrl} (status ${meta.status}): ${reason}`,
      {
        code: FeatureBugCode.CONTRACT_MISMATCH,
        cause: error,
        context: baseContext,
        details: {
          payloadPreview: maskSensitiveData(payload),
        },
      }
    );
  }

  if (typeof validationOutput === 'boolean') {
    if (validationOutput) {
      return payload as T;
    }

    throw new FeatureBugError(
      `API response payload failed contract validation for ${meta.method} ${sanitizedUrl} (status ${meta.status}).`,
      {
        code: FeatureBugCode.CONTRACT_MISMATCH,
        context: baseContext,
        details: {
          validationErrors: [
            'Response payload failed type guard validation.',
          ],
          payloadPreview: maskSensitiveData(payload),
        },
      }
    );
  }

  if (
    isPlainObject(validationOutput) &&
    typeof validationOutput.valid === 'boolean'
  ) {
    if (validationOutput.valid === true && 'data' in validationOutput) {
      return validationOutput.data as T;
    }

    if (
      validationOutput.valid === false &&
      isStringArray(validationOutput.errors)
    ) {
      const errorSummary =
        validationOutput.errors.length > 0
          ? `: ${validationOutput.errors.join('; ')}`
          : '.';

      throw new FeatureBugError(
        `API response payload failed contract validation for ${meta.method} ${sanitizedUrl} (status ${meta.status})${errorSummary}`,
        {
          code: FeatureBugCode.CONTRACT_MISMATCH,
          context: baseContext,
          details: {
            validationErrors: validationOutput.errors,
            payloadPreview: maskSensitiveData(payload),
          },
        }
      );
    }
  }

  throw new ScriptError(
    `API response validator returned an unexpected result shape for ${meta.method} ${sanitizedUrl} (status ${meta.status}).`,
    {
      code: ScriptErrorCode.DATA_VALIDATION_FAILED,
      context: baseContext,
      details: {
        receivedType:
          validationOutput === null ? 'null' : typeof validationOutput,
      },
    }
  );
}

/**
 * Determines whether an HTTP status code is transient and eligible for automatic retry.
 *
 * @param status - HTTP status code returned by the server.
 * @param retryStatuses - Optional custom retry status allow-list (defaults to {@link DEFAULT_TRANSIENT_HTTP_STATUSES}).
 * @returns `true` if `status` is an integer contained in the retryable status list.
 */
export function isTransientHttpStatus(
  status: number,
  retryStatuses?: readonly number[]
): boolean {
  if (!Number.isInteger(status)) {
    return false;
  }

  const effectiveStatuses = retryStatuses ?? DEFAULT_TRANSIENT_HTTP_STATUSES;
  return effectiveStatuses.includes(status);
}

/**
 * Determines whether an API error represents a transient transport or HTTP failure
 * eligible for retry.
 *
 * Returns `false` for {@link FeatureBugCode.CONTRACT_MISMATCH}, non-retryable HTTP statuses,
 * and configuration/test-data {@link ScriptError} codes (`INVALID_TEST_DATA`, `CONFIG_INVALID`,
 * `FRAMEWORK_MISCONFIGURATION`). Returns `true` for retryable {@link FeatureBugCode.UNEXPECTED_HTTP_STATUS}
 * responses, {@link ScriptErrorCode.ACTION_EXECUTION_FAILED} transport failures, and generic
 * network/timeout errors.
 *
 * @param error - Caught error value from an API request attempt.
 * @param retryStatuses - Optional custom HTTP status allow-list (defaults to {@link DEFAULT_TRANSIENT_HTTP_STATUSES}).
 * @returns `true` if the error should be treated as transient.
 */
export function isTransientApiError(
  error: unknown,
  retryStatuses?: readonly number[]
): boolean {
  if (isFeatureBugError(error)) {
    if (error.code === FeatureBugCode.CONTRACT_MISMATCH) {
      return false;
    }

    if (error.code === FeatureBugCode.UNEXPECTED_HTTP_STATUS) {
      const actualStatus = error.context.actualStatus;
      return (
        typeof actualStatus === 'number' &&
        isTransientHttpStatus(actualStatus, retryStatuses)
      );
    }

    return false;
  }

  if (isScriptError(error)) {
    if (
      error.code === ScriptErrorCode.INVALID_TEST_DATA ||
      error.code === ScriptErrorCode.CONFIG_INVALID ||
      error.code === ScriptErrorCode.FRAMEWORK_MISCONFIGURATION
    ) {
      return false;
    }

    return error.code === ScriptErrorCode.ACTION_EXECUTION_FAILED;
  }

  if (isFrameworkError(error)) {
    return false;
  }

  if (error instanceof Error) {
    return isTransientGenericError(error);
  }

  return false;
}
