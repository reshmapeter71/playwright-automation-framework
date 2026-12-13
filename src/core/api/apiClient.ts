import type {
  APIRequestContext,
  APIResponse as PlaywrightAPIResponse,
  TestInfo,
} from '@playwright/test';
import { getConfig, type RuntimeConfig } from '@config/index';
import {
  FeatureBugCode,
  FeatureBugError,
  ScriptError,
  ScriptErrorCode,
  attachErrorClassification,
  classifyError,
  isFrameworkError,
} from '@core/errors';
import type { ILogger } from '@core/logger';
import {
  isPlainObject,
  joinUrl,
  maskStringSecrets,
  retryWithBackoff,
  sanitizeUrl,
  type AuthHeaders,
  type IAuthProvider,
} from '@utils/index';
import type {
  ApiClientOptions,
  ApiRequestOptions,
  ApiResponse,
  ApiRetryConfig,
  HttpMethod,
  IApiClient,
  PlaywrightApiRequestOptions,
} from './api.types';
import {
  assertExpectedStatus,
  isStatusExpected,
  isTransientApiError,
  validateApiResponsePayload,
  validateExpectedStatusRule,
} from './apiValidators';

const SUPPORTED_HTTP_METHODS: ReadonlySet<HttpMethod> = new Set<HttpMethod>([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
]);

const IDEMPOTENT_HTTP_METHODS: ReadonlySet<HttpMethod> = new Set<HttpMethod>([
  'GET',
  'HEAD',
  'PUT',
  'DELETE',
  'OPTIONS',
]);

const HTTP_URL_PREFIX_PATTERN = /^https?:\/\//i;
const ANY_URL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const JSON_CONTENT_TYPE_PATTERN = /application\/([a-z0-9.+-]+\+)?json\b/i;
const TEXT_CONTENT_TYPE_PATTERN = /^\s*text\//i;

const MIN_HTTP_STATUS_CODE = 100;
const MAX_HTTP_STATUS_CODE = 599;
const DEFAULT_RETRY_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_INITIAL_DELAY_MS = 200;
const DEFAULT_RETRY_MAX_DELAY_MS = 5_000;
const DEFAULT_RETRY_BACKOFF_FACTOR = 2;
const MAX_ERROR_PREVIEW_LENGTH = 1000;

interface ParsedResponseMeta {
  readonly method: HttpMethod;
  readonly url: string;
  readonly status: number;
}

interface AttemptResponse<T> {
  readonly status: number;
  readonly statusText: string;
  readonly ok: boolean;
  readonly headers: Readonly<Record<string, string>>;
  readonly data: T;
  readonly rawText: string;
  readonly url: string;
}

/**
 * Defines an enumerable own property safely without triggering `__proto__` prototype mutation.
 */
function defineHeaderProperty(
  target: Record<string, string>,
  key: string,
  value: string
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * Validates and freezes a header dictionary into an immutable record.
 */
function cloneAndValidateHeaders(
  headers: unknown,
  errorCode: ScriptErrorCode,
  fieldName: string
): Readonly<Record<string, string>> {
  if (headers === undefined) {
    return Object.freeze({});
  }

  if (!isPlainObject(headers)) {
    throw new ScriptError(
      `Invalid ApiClient configuration: "${fieldName}" must be a plain key-value object.`,
      {
        code: errorCode,
        context: { field: fieldName },
      }
    );
  }

  const cloned: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (key.trim() === '') {
      throw new ScriptError(
        `Invalid ApiClient configuration: "${fieldName}" cannot contain a blank header name.`,
        {
          code: errorCode,
          context: { field: fieldName },
        }
      );
    }

    if (typeof value !== 'string') {
      throw new ScriptError(
        `Invalid ApiClient configuration: header "${key}" in "${fieldName}" must have a string value.`,
        {
          code: errorCode,
          context: {
            field: fieldName,
            headerName: key,
          },
        }
      );
    }

    defineHeaderProperty(cloned, key, value);
  }

  return Object.freeze(cloned);
}

/**
 * Clones Playwright response headers into a frozen immutable dictionary.
 */
function cloneResponseHeaders(
  headers: Record<string, string> | undefined
): Readonly<Record<string, string>> {
  if (headers === undefined || headers === null) {
    return Object.freeze({});
  }

  const cloned: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === 'string') {
      defineHeaderProperty(cloned, key, value);
    }
  }

  return Object.freeze(cloned);
}

/**
 * Merges ordered header layers case-insensitively so later layers replace earlier
 * entries with the same lowercased header name without creating duplicate casing keys.
 */
function mergeHeadersCaseInsensitive(
  ...layers: ReadonlyArray<Readonly<Record<string, string>> | undefined>
): Record<string, string> {
  const mergedMap = new Map<string, { readonly key: string; readonly value: string }>();

  for (const layer of layers) {
    if (layer === undefined) {
      continue;
    }

    for (const [key, value] of Object.entries(layer)) {
      const lowerKey = key.toLowerCase();
      if (mergedMap.has(lowerKey)) {
        mergedMap.delete(lowerKey);
      }
      mergedMap.set(lowerKey, { key, value });
    }
  }

  const result: Record<string, string> = {};
  for (const entry of mergedMap.values()) {
    defineHeaderProperty(result, entry.key, entry.value);
  }

  return result;
}

/**
 * Performs a case-insensitive lookup for a single HTTP header value.
 */
function getHeaderCaseInsensitive(
  headers: Readonly<Record<string, string>>,
  targetName: string
): string | undefined {
  const targetLower = targetName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === targetLower) {
      return value;
    }
  }
  return undefined;
}

/**
 * Validates that a base URL is a non-empty `http:` or `https:` URL with a valid host.
 */
function validateBaseUrl(rawBaseUrl: unknown): string {
  if (typeof rawBaseUrl !== 'string' || rawBaseUrl.trim() === '') {
    throw new ScriptError(
      'Invalid ApiClient configuration: "baseUrl" must be a non-empty HTTP(S) URL.',
      {
        code: ScriptErrorCode.CONFIG_INVALID,
        context: { field: 'baseUrl' },
      }
    );
  }

  const trimmed = rawBaseUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (error: unknown) {
    throw new ScriptError(
      `Invalid ApiClient configuration: "baseUrl" ("${sanitizeUrl(trimmed)}") is not a valid URL.`,
      {
        code: ScriptErrorCode.CONFIG_INVALID,
        context: {
          field: 'baseUrl',
          url: sanitizeUrl(trimmed),
        },
        cause: error,
      }
    );
  }

  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.host === ''
  ) {
    throw new ScriptError(
      `Invalid ApiClient configuration: "baseUrl" ("${sanitizeUrl(trimmed)}") must use http:// or https:// protocol.`,
      {
        code: ScriptErrorCode.CONFIG_INVALID,
        context: {
          field: 'baseUrl',
          url: sanitizeUrl(trimmed),
          protocol: parsed.protocol,
        },
      }
    );
  }

  return trimmed;
}

/**
 * Validates that a client timeout is a finite positive number in milliseconds.
 */
function validateTimeoutMs(rawTimeoutMs: unknown): number {
  if (
    typeof rawTimeoutMs !== 'number' ||
    !Number.isFinite(rawTimeoutMs) ||
    rawTimeoutMs <= 0
  ) {
    throw new ScriptError(
      `Invalid ApiClient configuration: "timeoutMs" must be a finite number > 0 (received ${String(rawTimeoutMs)}).`,
      {
        code: ScriptErrorCode.CONFIG_INVALID,
        context: {
          field: 'timeoutMs',
          timeoutMs: rawTimeoutMs,
        },
      }
    );
  }

  return rawTimeoutMs;
}

/**
 * Validates an {@link ApiRetryConfig} object and returns a frozen defensive copy.
 */
function validateAndFreezeRetryConfig(
  retryConfig: unknown,
  errorCode: ScriptErrorCode,
  fieldName: string
): ApiRetryConfig | undefined {
  if (retryConfig === undefined) {
    return undefined;
  }

  if (!isPlainObject(retryConfig)) {
    throw new ScriptError(
      `Invalid ApiClient configuration: "${fieldName}" must be a plain configuration object.`,
      {
        code: errorCode,
        context: { field: fieldName },
      }
    );
  }

  const candidate = retryConfig as ApiRetryConfig;

  if (candidate.enabled !== undefined && typeof candidate.enabled !== 'boolean') {
    throw new ScriptError(
      `Invalid ${fieldName}.enabled: expected a boolean value.`,
      {
        code: errorCode,
        context: { field: `${fieldName}.enabled`, value: candidate.enabled },
      }
    );
  }

  if (
    candidate.retryNonIdempotent !== undefined &&
    typeof candidate.retryNonIdempotent !== 'boolean'
  ) {
    throw new ScriptError(
      `Invalid ${fieldName}.retryNonIdempotent: expected a boolean value.`,
      {
        code: errorCode,
        context: {
          field: `${fieldName}.retryNonIdempotent`,
          value: candidate.retryNonIdempotent,
        },
      }
    );
  }

  if (
    candidate.maxAttempts !== undefined &&
    (typeof candidate.maxAttempts !== 'number' ||
      !Number.isInteger(candidate.maxAttempts) ||
      candidate.maxAttempts < 1)
  ) {
    throw new ScriptError(
      `Invalid ${fieldName}.maxAttempts (${String(candidate.maxAttempts)}): expected an integer >= 1.`,
      {
        code: errorCode,
        context: {
          field: `${fieldName}.maxAttempts`,
          maxAttempts: candidate.maxAttempts,
        },
      }
    );
  }

  if (
    candidate.initialDelayMs !== undefined &&
    (typeof candidate.initialDelayMs !== 'number' ||
      !Number.isFinite(candidate.initialDelayMs) ||
      candidate.initialDelayMs < 0)
  ) {
    throw new ScriptError(
      `Invalid ${fieldName}.initialDelayMs (${String(candidate.initialDelayMs)}): expected a finite number >= 0.`,
      {
        code: errorCode,
        context: {
          field: `${fieldName}.initialDelayMs`,
          initialDelayMs: candidate.initialDelayMs,
        },
      }
    );
  }

  if (
    candidate.maxDelayMs !== undefined &&
    (typeof candidate.maxDelayMs !== 'number' ||
      !Number.isFinite(candidate.maxDelayMs) ||
      candidate.maxDelayMs < 0)
  ) {
    throw new ScriptError(
      `Invalid ${fieldName}.maxDelayMs (${String(candidate.maxDelayMs)}): expected a finite number >= 0.`,
      {
        code: errorCode,
        context: {
          field: `${fieldName}.maxDelayMs`,
          maxDelayMs: candidate.maxDelayMs,
        },
      }
    );
  }

  if (
    candidate.backoffFactor !== undefined &&
    (typeof candidate.backoffFactor !== 'number' ||
      !Number.isFinite(candidate.backoffFactor) ||
      candidate.backoffFactor < 1)
  ) {
    throw new ScriptError(
      `Invalid ${fieldName}.backoffFactor (${String(candidate.backoffFactor)}): expected a finite number >= 1.`,
      {
        code: errorCode,
        context: {
          field: `${fieldName}.backoffFactor`,
          backoffFactor: candidate.backoffFactor,
        },
      }
    );
  }

  let frozenStatuses: readonly number[] | undefined;
  if (candidate.retryOnStatuses !== undefined) {
    if (!Array.isArray(candidate.retryOnStatuses)) {
      throw new ScriptError(
        `Invalid ${fieldName}.retryOnStatuses: expected an array of HTTP status codes (${MIN_HTTP_STATUS_CODE}-${MAX_HTTP_STATUS_CODE}).`,
        {
          code: errorCode,
          context: { field: `${fieldName}.retryOnStatuses` },
        }
      );
    }

    for (let i = 0; i < candidate.retryOnStatuses.length; i++) {
      const status: unknown = candidate.retryOnStatuses[i];
      if (
        typeof status !== 'number' ||
        !Number.isInteger(status) ||
        status < MIN_HTTP_STATUS_CODE ||
        status > MAX_HTTP_STATUS_CODE
      ) {
        throw new ScriptError(
          `Invalid ${fieldName}.retryOnStatuses element at index ${i} (${String(status)}): expected an integer HTTP status code (${MIN_HTTP_STATUS_CODE}-${MAX_HTTP_STATUS_CODE}).`,
          {
            code: errorCode,
            context: {
              field: `${fieldName}.retryOnStatuses`,
              index: i,
              status,
            },
          }
        );
      }
    }

    frozenStatuses = Object.freeze([...candidate.retryOnStatuses]);
  }

  return Object.freeze({
    ...(candidate.enabled !== undefined ? { enabled: candidate.enabled } : {}),
    ...(candidate.maxAttempts !== undefined
      ? { maxAttempts: candidate.maxAttempts }
      : {}),
    ...(candidate.initialDelayMs !== undefined
      ? { initialDelayMs: candidate.initialDelayMs }
      : {}),
    ...(candidate.maxDelayMs !== undefined
      ? { maxDelayMs: candidate.maxDelayMs }
      : {}),
    ...(candidate.backoffFactor !== undefined
      ? { backoffFactor: candidate.backoffFactor }
      : {}),
    ...(frozenStatuses !== undefined ? { retryOnStatuses: frozenStatuses } : {}),
    ...(candidate.retryNonIdempotent !== undefined
      ? { retryNonIdempotent: candidate.retryNonIdempotent }
      : {}),
  });
}

/**
 * Validates and normalizes an HTTP method string against {@link SUPPORTED_HTTP_METHODS}.
 */
function normalizeHttpMethod(method: unknown): HttpMethod {
  if (typeof method !== 'string' || method.trim() === '') {
    throw new ScriptError(
      'Invalid HTTP method: expected a non-empty supported HTTP method.',
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        context: { method },
      }
    );
  }

  const normalized = method.trim().toUpperCase() as HttpMethod;
  if (!SUPPORTED_HTTP_METHODS.has(normalized)) {
    throw new ScriptError(
      `Unsupported HTTP method "${String(method)}".`,
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        context: { method },
      }
    );
  }

  return normalized;
}

/**
 * Resolves a relative endpoint or absolute HTTP(S) URL against `baseUrl`.
 */
function resolveEndpointUrl(
  baseUrl: string,
  endpoint: unknown,
  method: HttpMethod
): string {
  if (typeof endpoint !== 'string' || endpoint.trim() === '') {
    throw new ScriptError(
      `Invalid API endpoint for ${method}: expected a non-empty path or URL.`,
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        context: { method },
      }
    );
  }

  const trimmedEndpoint = endpoint.trim();

  if (HTTP_URL_PREFIX_PATTERN.test(trimmedEndpoint)) {
    try {
      const parsed = new URL(trimmedEndpoint);
      if (parsed.host === '') {
        throw new Error('Missing URL host.');
      }
      return trimmedEndpoint;
    } catch (error: unknown) {
      throw new ScriptError(
        `Invalid API endpoint URL "${sanitizeUrl(trimmedEndpoint)}" for ${method}.`,
        {
          code: ScriptErrorCode.INVALID_TEST_DATA,
          context: {
            method,
            url: sanitizeUrl(trimmedEndpoint),
          },
          cause: error,
        }
      );
    }
  }

  if (ANY_URL_SCHEME_PATTERN.test(trimmedEndpoint)) {
    throw new ScriptError(
      `Unsupported URL scheme in API endpoint "${sanitizeUrl(trimmedEndpoint)}" for ${method}: only http:// and https:// URLs are supported.`,
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        context: {
          method,
          url: sanitizeUrl(trimmedEndpoint),
        },
      }
    );
  }

  return joinUrl(baseUrl, trimmedEndpoint);
}

/**
 * Checks whether an HTTP method is idempotent and safely retryable by default.
 */
function isIdempotent(method: HttpMethod): boolean {
  return IDEMPOTENT_HTTP_METHODS.has(method);
}

/**
 * Safely extracts a secret-masked message string from an unknown thrown value.
 */
function getSafeErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    try {
      return maskStringSecrets(error.message);
    } catch {
      return 'Unknown error';
    }
  }

  try {
    return maskStringSecrets(String(error));
  } catch {
    return 'Unknown error';
  }
}

/**
 * Checks whether an unknown thrown value represents an `AbortError` cancellation.
 */
function isAbortError(value: unknown): boolean {
  if (value === null || typeof value !== 'object') {
    return false;
  }

  try {
    return (value as { name?: unknown }).name === 'AbortError';
  } catch {
    return false;
  }
}

/**
 * Normalizes an aborted `AbortSignal` or caught abort value into an `Error` instance.
 */
function toAbortError(signal: AbortSignal | undefined, caught: unknown): Error {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error) {
    return reason;
  }

  if (caught instanceof Error && isAbortError(caught)) {
    return caught;
  }

  const message =
    typeof reason === 'string' && reason.trim() !== ''
      ? maskStringSecrets(reason)
      : 'API request was aborted.';
  const abortError = new Error(message);
  abortError.name = 'AbortError';
  return abortError;
}

/**
 * Builds a truncated, secret-masked response preview string for diagnostic error details.
 */
function buildMaskedPreview(rawText: string): string {
  const masked = maskStringSecrets(rawText);
  if (masked.length <= MAX_ERROR_PREVIEW_LENGTH) {
    return masked;
  }
  return `${masked.slice(0, MAX_ERROR_PREVIEW_LENGTH - 3)}...`;
}

/**
 * Parses raw HTTP response text according to `responseType`, `validator` presence, and `content-type`.
 */
function parseResponseBody<T>(
  rawText: string,
  responseHeaders: Readonly<Record<string, string>>,
  responseType: 'auto' | 'json' | 'text',
  hasValidator: boolean,
  meta: ParsedResponseMeta
): T {
  if (responseType === 'text') {
    return rawText as unknown as T;
  }

  const trimmed = rawText.trim();
  const baseContext = {
    method: meta.method,
    url: meta.url,
    status: meta.status,
  };

  if (responseType === 'json' || hasValidator) {
    if (trimmed === '') {
      throw new FeatureBugError(
        `Expected JSON response body for ${meta.method} ${meta.url} (status ${meta.status}), but received an empty response.`,
        {
          code: FeatureBugCode.CONTRACT_MISMATCH,
          context: baseContext,
          details: { responsePreview: '' },
        }
      );
    }

    try {
      return JSON.parse(rawText) as T;
    } catch (error: unknown) {
      throw new FeatureBugError(
        `Invalid JSON response body for ${meta.method} ${meta.url} (status ${meta.status}).`,
        {
          code: FeatureBugCode.CONTRACT_MISMATCH,
          cause: error,
          context: baseContext,
          details: {
            responsePreview: buildMaskedPreview(rawText),
          },
        }
      );
    }
  }

  if (trimmed === '') {
    return undefined as T;
  }

  const contentType =
    getHeaderCaseInsensitive(responseHeaders, 'content-type') ?? '';

  if (JSON_CONTENT_TYPE_PATTERN.test(contentType)) {
    try {
      return JSON.parse(rawText) as T;
    } catch (error: unknown) {
      throw new FeatureBugError(
        `Malformed JSON response body for ${meta.method} ${meta.url} (status ${meta.status}).`,
        {
          code: FeatureBugCode.CONTRACT_MISMATCH,
          cause: error,
          context: baseContext,
          details: {
            contentType,
            responsePreview: buildMaskedPreview(rawText),
          },
        }
      );
    }
  }

  if (
    !TEXT_CONTENT_TYPE_PATTERN.test(contentType) &&
    (trimmed.startsWith('{') || trimmed.startsWith('['))
  ) {
    try {
      return JSON.parse(rawText) as T;
    } catch {
      return rawText as unknown as T;
    }
  }

  return rawText as unknown as T;
}

/**
 * Attaches only defined Playwright transport options to the `requestContext.fetch` options payload.
 */
function buildPlaywrightFetchOptions(
  method: HttpMethod,
  headers: Record<string, string>,
  timeoutMs: number,
  options?: ApiRequestOptions<unknown>
): PlaywrightApiRequestOptions {
  const fetchOptions: PlaywrightApiRequestOptions = {
    method,
    timeout: timeoutMs,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(options?.params !== undefined ? { params: options.params } : {}),
    ...(options?.data !== undefined ? { data: options.data } : {}),
    ...(options?.form !== undefined ? { form: options.form } : {}),
    ...(options?.multipart !== undefined
      ? { multipart: options.multipart }
      : {}),
    ...(options?.maxRedirects !== undefined
      ? { maxRedirects: options.maxRedirects }
      : {}),
    ...(options?.ignoreHTTPSErrors !== undefined
      ? { ignoreHTTPSErrors: options.ignoreHTTPSErrors }
      : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  };

  return fetchOptions;
}

/**
 * Extracts an integer HTTP status code from a classified error's context if present.
 */
function extractErrorStatus(
  error: ReturnType<typeof classifyError>
): number | undefined {
  const candidate = error.context.actualStatus ?? error.context.status;
  return typeof candidate === 'number' && Number.isInteger(candidate)
    ? candidate
    : undefined;
}

/**
 * Extracts a sanitized URL from a classified error's context or falls back to `fallbackUrl`.
 */
function extractSanitizedErrorUrl(
  error: ReturnType<typeof classifyError>,
  fallbackUrl: string
): string {
  const candidate = error.context.url;
  return typeof candidate === 'string' && candidate.trim() !== ''
    ? sanitizeUrl(candidate)
    : fallbackUrl;
}

/**
 * Type-safe HTTP API client wrapping Playwright's {@link APIRequestContext} with
 * case-insensitive header merging, automatic 401 token refresh, opt-in transient retries,
 * status assertions, response schema validation, secret sanitization, and failure classification.
 */
export class ApiClient implements IApiClient {
  private readonly requestContext: APIRequestContext;
  private readonly logger: ILogger;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly authProvider: IAuthProvider | undefined;
  private readonly defaultHeaders: Readonly<Record<string, string>>;
  private readonly defaultRetry: ApiRetryConfig | undefined;
  private readonly refreshAuthOnUnauthorized: boolean;
  private readonly ownsRequestContext: boolean;
  private readonly testInfo:
    | Pick<TestInfo, 'annotations' | 'attachments' | 'attach'>
    | undefined;

  private disposed = false;
  private disposePromise: Promise<void> | null = null;

  /**
   * Creates a validated {@link ApiClient} instance.
   *
   * @param options - Playwright `APIRequestContext`, logger, base URL, auth provider, timeouts, and defaults.
   * @throws {ScriptError} With code {@link ScriptErrorCode.FRAMEWORK_MISCONFIGURATION} when required
   *   dependencies (`options`, `requestContext`, `logger`) are missing, or {@link ScriptErrorCode.CONFIG_INVALID}
   *   when `baseUrl`, `timeoutMs`, `defaultHeaders`, or `defaultRetry` is invalid.
   */
  constructor(options: ApiClientOptions) {
    if (options === null || options === undefined || typeof options !== 'object') {
      throw new ScriptError('ApiClient requires a valid options object.', {
        code: ScriptErrorCode.FRAMEWORK_MISCONFIGURATION,
      });
    }

    if (
      options.requestContext === undefined ||
      options.requestContext === null ||
      typeof options.requestContext !== 'object' ||
      typeof options.requestContext.fetch !== 'function'
    ) {
      throw new ScriptError(
        'ApiClient requires a valid Playwright "requestContext" with a fetch() method.',
        { code: ScriptErrorCode.FRAMEWORK_MISCONFIGURATION }
      );
    }

    if (
      options.logger === undefined ||
      options.logger === null ||
      typeof options.logger !== 'object' ||
      typeof options.logger.child !== 'function'
    ) {
      throw new ScriptError(
        'ApiClient requires a valid "logger" instance.',
        { code: ScriptErrorCode.FRAMEWORK_MISCONFIGURATION }
      );
    }

    if (
      options.authProvider !== undefined &&
      (options.authProvider === null ||
        typeof options.authProvider !== 'object' ||
        typeof options.authProvider.getAuthHeaders !== 'function')
    ) {
      throw new ScriptError(
        'Invalid ApiClient configuration: "authProvider" must implement IAuthProvider.',
        { code: ScriptErrorCode.FRAMEWORK_MISCONFIGURATION }
      );
    }

    let runtimeConfig: RuntimeConfig | undefined = options.config;
    const resolveRuntimeConfig = (): RuntimeConfig => {
      if (runtimeConfig === undefined) {
        runtimeConfig = getConfig();
      }
      return runtimeConfig;
    };

    const rawBaseUrl =
      options.baseUrl ??
      options.config?.apiBaseUrl ??
      resolveRuntimeConfig().apiBaseUrl;
    const rawTimeoutMs =
      options.timeoutMs ??
      options.config?.timeouts?.apiMs ??
      resolveRuntimeConfig().timeouts?.apiMs;

    this.requestContext = options.requestContext;
    this.logger = options.logger.child('API');
    this.baseUrl = validateBaseUrl(rawBaseUrl);
    this.timeoutMs = validateTimeoutMs(rawTimeoutMs);
    this.authProvider = options.authProvider;
    this.defaultHeaders = cloneAndValidateHeaders(
      options.defaultHeaders,
      ScriptErrorCode.CONFIG_INVALID,
      'defaultHeaders'
    );
    this.defaultRetry = validateAndFreezeRetryConfig(
      options.defaultRetry,
      ScriptErrorCode.CONFIG_INVALID,
      'defaultRetry'
    );

    if (
      options.refreshAuthOnUnauthorized !== undefined &&
      typeof options.refreshAuthOnUnauthorized !== 'boolean'
    ) {
      throw new ScriptError(
        'Invalid ApiClient configuration: "refreshAuthOnUnauthorized" must be a boolean.',
        { code: ScriptErrorCode.CONFIG_INVALID }
      );
    }
    this.refreshAuthOnUnauthorized = options.refreshAuthOnUnauthorized ?? true;

    if (
      options.ownsRequestContext !== undefined &&
      typeof options.ownsRequestContext !== 'boolean'
    ) {
      throw new ScriptError(
        'Invalid ApiClient configuration: "ownsRequestContext" must be a boolean.',
        { code: ScriptErrorCode.CONFIG_INVALID }
      );
    }
    this.ownsRequestContext = options.ownsRequestContext ?? false;

    this.testInfo = options.testInfo;
  }

  /**
   * Sends an HTTP `GET` request.
   *
   * @typeParam T - Expected parsed response payload type.
   * @param endpoint - Relative endpoint path or full HTTP(S) URL.
   * @param options - Optional request parameters, headers, status rules, validator, and retries.
   * @returns Promise resolving to the typed {@link ApiResponse}.
   */
  get<T = unknown>(
    endpoint: string,
    options?: ApiRequestOptions<T>
  ): Promise<ApiResponse<T>> {
    return this.request<T>('GET', endpoint, options);
  }

  /**
   * Sends an HTTP `POST` request.
   *
   * @typeParam T - Expected parsed response payload type.
   * @param endpoint - Relative endpoint path or full HTTP(S) URL.
   * @param options - Optional payload, headers, status rules, validator, and retries.
   * @returns Promise resolving to the typed {@link ApiResponse}.
   */
  post<T = unknown>(
    endpoint: string,
    options?: ApiRequestOptions<T>
  ): Promise<ApiResponse<T>> {
    return this.request<T>('POST', endpoint, options);
  }

  /**
   * Sends an HTTP `PUT` request.
   *
   * @typeParam T - Expected parsed response payload type.
   * @param endpoint - Relative endpoint path or full HTTP(S) URL.
   * @param options - Optional payload, headers, status rules, validator, and retries.
   * @returns Promise resolving to the typed {@link ApiResponse}.
   */
  put<T = unknown>(
    endpoint: string,
    options?: ApiRequestOptions<T>
  ): Promise<ApiResponse<T>> {
    return this.request<T>('PUT', endpoint, options);
  }

  /**
   * Sends an HTTP `PATCH` request.
   *
   * @typeParam T - Expected parsed response payload type.
   * @param endpoint - Relative endpoint path or full HTTP(S) URL.
   * @param options - Optional payload, headers, status rules, validator, and retries.
   * @returns Promise resolving to the typed {@link ApiResponse}.
   */
  patch<T = unknown>(
    endpoint: string,
    options?: ApiRequestOptions<T>
  ): Promise<ApiResponse<T>> {
    return this.request<T>('PATCH', endpoint, options);
  }

  /**
   * Sends an HTTP `DELETE` request.
   *
   * @typeParam T - Expected parsed response payload type.
   * @param endpoint - Relative endpoint path or full HTTP(S) URL.
   * @param options - Optional request parameters, headers, status rules, validator, and retries.
   * @returns Promise resolving to the typed {@link ApiResponse}.
   */
  delete<T = unknown>(
    endpoint: string,
    options?: ApiRequestOptions<T>
  ): Promise<ApiResponse<T>> {
    return this.request<T>('DELETE', endpoint, options);
  }

  /**
   * Sends an HTTP request using an explicit {@link HttpMethod} with full validation,
   * auth header injection, optional 401 refresh + single retry, opt-in transient retries,
   * status/schema validation, and structured failure classification.
   *
   * @typeParam T - Expected parsed response payload type.
   * @param method - HTTP method to execute.
   * @param endpoint - Relative endpoint path or full HTTP(S) URL.
   * @param options - Optional payload, headers, status rules, validator, and retries.
   * @returns Promise resolving to the typed {@link ApiResponse}.
   * @throws {ScriptError} When request options, endpoint, client state, auth retrieval, or transport fail.
   * @throws {FeatureBugError} When the HTTP status is unexpected or JSON/schema validation fails.
   */
  async request<T = unknown>(
    method: HttpMethod,
    endpoint: string,
    options?: ApiRequestOptions<T>
  ): Promise<ApiResponse<T>> {
    const startTime = performance.now();
    let resolvedMethod: HttpMethod = 'GET';
    let sanitizedResolvedUrl =
      typeof endpoint === 'string' && endpoint.trim() !== ''
        ? sanitizeUrl(endpoint.trim())
        : '[InvalidEndpoint]';

    try {
      resolvedMethod = normalizeHttpMethod(method);

      if (
        options !== undefined &&
        (options === null || typeof options !== 'object' || Array.isArray(options))
      ) {
        throw new ScriptError(
          'Invalid API request options: expected an options object.',
          {
            code: ScriptErrorCode.INVALID_TEST_DATA,
            context: { method: resolvedMethod, url: sanitizedResolvedUrl },
          }
        );
      }

      const resolvedUrl = resolveEndpointUrl(
        this.baseUrl,
        endpoint,
        resolvedMethod
      );
      sanitizedResolvedUrl = sanitizeUrl(resolvedUrl);

      if (this.ownsRequestContext && this.disposed) {
        throw new ScriptError(
          `Cannot execute ${resolvedMethod} ${sanitizedResolvedUrl}: ApiClient has already been disposed.`,
          {
            code: ScriptErrorCode.FRAMEWORK_MISCONFIGURATION,
            context: { method: resolvedMethod, url: sanitizedResolvedUrl },
          }
        );
      }

      validateExpectedStatusRule(options?.expectedStatus);

      if (
        options?.responseType !== undefined &&
        options.responseType !== 'auto' &&
        options.responseType !== 'json' &&
        options.responseType !== 'text'
      ) {
        throw new ScriptError(
          `Invalid responseType "${String(options.responseType)}": expected 'auto', 'json', or 'text'.`,
          {
            code: ScriptErrorCode.INVALID_TEST_DATA,
            context: { method: resolvedMethod, url: sanitizedResolvedUrl },
          }
        );
      }

      if (
        options?.validator !== undefined &&
        typeof options.validator !== 'function'
      ) {
        throw new ScriptError(
          `Invalid API response validator for ${resolvedMethod} ${sanitizedResolvedUrl}: expected a validator function.`,
          {
            code: ScriptErrorCode.INVALID_TEST_DATA,
            context: { method: resolvedMethod, url: sanitizedResolvedUrl },
          }
        );
      }

      if (options?.timeout !== undefined) {
        if (
          typeof options.timeout !== 'number' ||
          !Number.isFinite(options.timeout) ||
          options.timeout < 0
        ) {
          throw new ScriptError(
            `Invalid request timeout (${String(options.timeout)}): expected a finite number >= 0.`,
            {
              code: ScriptErrorCode.INVALID_TEST_DATA,
              context: {
                method: resolvedMethod,
                url: sanitizedResolvedUrl,
                timeout: options.timeout,
              },
            }
          );
        }
      }

      const validatedPerRequestHeaders = cloneAndValidateHeaders(
        options?.headers,
        ScriptErrorCode.INVALID_TEST_DATA,
        'headers'
      );
      const validatedPerRequestRetry = validateAndFreezeRetryConfig(
        options?.retry,
        ScriptErrorCode.INVALID_TEST_DATA,
        'retry'
      );

      const mergedRetry: ApiRetryConfig = {
        ...(this.defaultRetry ?? {}),
        ...(validatedPerRequestRetry ?? {}),
      };

      const effectiveTimeoutMs = options?.timeout ?? this.timeoutMs;
      const shouldRetryWithBackoff =
        mergedRetry.enabled === true &&
        (isIdempotent(resolvedMethod) || mergedRetry.retryNonIdempotent === true);

      this.logger.debug(`Sending API ${resolvedMethod} ${sanitizedResolvedUrl}`, {
        metadata: {
          method: resolvedMethod,
          url: sanitizedResolvedUrl,
          ...(options?.description !== undefined
            ? { description: options.description }
            : {}),
        },
      });

      const runAttempt = (): Promise<AttemptResponse<T>> =>
        this.executeSingleAttempt<T>(
          resolvedMethod,
          resolvedUrl,
          sanitizedResolvedUrl,
          effectiveTimeoutMs,
          validatedPerRequestHeaders,
          options
        );

      let attemptResult: AttemptResponse<T>;
      if (shouldRetryWithBackoff) {
        const initialDelayMs =
          mergedRetry.initialDelayMs ?? DEFAULT_RETRY_INITIAL_DELAY_MS;
        const maxDelayMs =
          mergedRetry.maxDelayMs ??
          Math.max(initialDelayMs, DEFAULT_RETRY_MAX_DELAY_MS);

        attemptResult = await retryWithBackoff(runAttempt, {
          maxAttempts: mergedRetry.maxAttempts ?? DEFAULT_RETRY_MAX_ATTEMPTS,
          initialDelayMs,
          maxDelayMs,
          backoffFactor:
            mergedRetry.backoffFactor ?? DEFAULT_RETRY_BACKOFF_FACTOR,
          shouldRetry: (error: unknown): boolean =>
            isTransientApiError(error, mergedRetry.retryOnStatuses),
          onRetry: (error: unknown, attempt: number, delayMs: number): void => {
            this.logger.warn(
              `Retrying API ${resolvedMethod} ${sanitizedResolvedUrl} after attempt ${attempt} (waiting ${delayMs}ms)`,
              {
                metadata: {
                  method: resolvedMethod,
                  url: sanitizedResolvedUrl,
                  attempt,
                  delayMs,
                  reason: getSafeErrorMessage(error),
                },
              }
            );
          },
          ...(options?.signal !== undefined ? { signal: options.signal } : {}),
        });
      } else {
        if (options?.signal?.aborted) {
          throw toAbortError(options.signal, undefined);
        }
        attemptResult = await runAttempt();
      }

      const durationMs = Math.max(0, Math.round(performance.now() - startTime));

      this.logger.info(
        `API ${resolvedMethod} ${attemptResult.url} -> ${attemptResult.status}`,
        {
          durationMs,
          metadata: {
            method: resolvedMethod,
            url: attemptResult.url,
            status: attemptResult.status,
            ok: attemptResult.ok,
            ...(options?.description !== undefined
              ? { description: options.description }
              : {}),
          },
        }
      );

      return {
        ...attemptResult,
        durationMs,
      };
    } catch (error: unknown) {
      const durationMs = Math.max(0, Math.round(performance.now() - startTime));
      const classifiedError = classifyError(error, {
        context: {
          method: resolvedMethod,
          url: sanitizedResolvedUrl,
        },
      });
      const status = extractErrorStatus(classifiedError);
      const sanitizedErrorUrl = extractSanitizedErrorUrl(
        classifiedError,
        sanitizedResolvedUrl
      );

      this.logger.error(
        `API ${resolvedMethod} ${sanitizedErrorUrl} failed: ${classifiedError.message}`,
        {
          durationMs,
          metadata: {
            method: resolvedMethod,
            url: sanitizedErrorUrl,
            errorCategory: classifiedError.category,
            errorCode: classifiedError.code,
            ...(status !== undefined ? { status } : {}),
            ...(options?.description !== undefined
              ? { description: options.description }
              : {}),
          },
        }
      );

      if (this.testInfo !== undefined) {
        await attachErrorClassification(classifiedError, this.testInfo, {
          extraContext: {
            method: resolvedMethod,
            url: sanitizedErrorUrl,
            ...(status !== undefined ? { status } : {}),
          },
        });
      }

      throw classifiedError;
    }
  }

  /**
   * Releases underlying resources by calling `requestContext.dispose()` when
   * `ownsRequestContext` is `true`. Safe and idempotent across multiple invocations.
   */
  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }

    if (this.disposePromise !== null) {
      return this.disposePromise;
    }

    this.disposed = true;

    if (!this.ownsRequestContext) {
      return;
    }

    this.logger.debug('Disposing owned Playwright APIRequestContext.');
    this.disposePromise = Promise.resolve(this.requestContext.dispose()).finally(
      () => {
        this.disposePromise = null;
      }
    );

    return this.disposePromise;
  }

  private async buildRequestHeaders(
    perRequestHeaders: Readonly<Record<string, string>>,
    skipAuth: boolean,
    forceRefreshAuth: boolean,
    method: HttpMethod,
    sanitizedUrl: string
  ): Promise<Record<string, string>> {
    let authHeaders: AuthHeaders | undefined;

    if (!skipAuth && this.authProvider !== undefined) {
      try {
        authHeaders = await this.authProvider.getAuthHeaders(forceRefreshAuth);
      } catch (error: unknown) {
        if (isFrameworkError(error)) {
          throw error;
        }

        throw new ScriptError(
          `Failed to acquire authentication headers for ${method} ${sanitizedUrl}: ${getSafeErrorMessage(error)}`,
          {
            code: ScriptErrorCode.ACTION_EXECUTION_FAILED,
            cause: error,
            context: {
              method,
              url: sanitizedUrl,
            },
          }
        );
      }
    }

    const validatedAuthHeaders =
      authHeaders !== undefined && authHeaders !== null
        ? cloneAndValidateHeaders(
            authHeaders,
            ScriptErrorCode.FRAMEWORK_MISCONFIGURATION,
            'authHeaders'
          )
        : undefined;

    return mergeHeadersCaseInsensitive(
      this.defaultHeaders,
      validatedAuthHeaders,
      perRequestHeaders
    );
  }

  private async runTransportStep<TResult>(
    operation: () => Promise<TResult>,
    failureMessage: string,
    method: HttpMethod,
    sanitizedUrl: string,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<TResult> {
    try {
      return await operation();
    } catch (error: unknown) {
      if (isFrameworkError(error)) {
        throw error;
      }

      if (signal?.aborted || isAbortError(error)) {
        throw toAbortError(signal, error);
      }

      throw new ScriptError(
        `${failureMessage}: ${getSafeErrorMessage(error)}`,
        {
          code: ScriptErrorCode.ACTION_EXECUTION_FAILED,
          cause: error,
          context: {
            method,
            url: sanitizedUrl,
            timeoutMs,
          },
        }
      );
    }
  }

  private executeFetch(
    method: HttpMethod,
    resolvedUrl: string,
    sanitizedUrl: string,
    fetchOptions: PlaywrightApiRequestOptions,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<PlaywrightAPIResponse> {
    return this.runTransportStep(
      () => this.requestContext.fetch(resolvedUrl, fetchOptions),
      `API ${method} ${sanitizedUrl} transport failed`,
      method,
      sanitizedUrl,
      timeoutMs,
      signal
    );
  }

  private readResponseText(
    response: PlaywrightAPIResponse,
    method: HttpMethod,
    sanitizedUrl: string,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<string> {
    return this.runTransportStep(
      () => response.text(),
      `Failed to read API response body for ${method} ${sanitizedUrl}`,
      method,
      sanitizedUrl,
      timeoutMs,
      signal
    );
  }

  private async executeSingleAttempt<T>(
    method: HttpMethod,
    resolvedUrl: string,
    sanitizedResolvedUrl: string,
    effectiveTimeoutMs: number,
    perRequestHeaders: Readonly<Record<string, string>>,
    options?: ApiRequestOptions<T>
  ): Promise<AttemptResponse<T>> {
    const skipAuth = options?.skipAuth === true;
    const initialHeaders = await this.buildRequestHeaders(
      perRequestHeaders,
      skipAuth,
      false,
      method,
      sanitizedResolvedUrl
    );
    const initialFetchOptions = buildPlaywrightFetchOptions(
      method,
      initialHeaders,
      effectiveTimeoutMs,
      options
    );

    let response = await this.executeFetch(
      method,
      resolvedUrl,
      sanitizedResolvedUrl,
      initialFetchOptions,
      effectiveTimeoutMs,
      options?.signal
    );

    const refreshOnUnauthorized =
      options?.refreshAuthOnUnauthorized ?? this.refreshAuthOnUnauthorized;

    if (
      response.status() === 401 &&
      this.authProvider !== undefined &&
      !skipAuth &&
      refreshOnUnauthorized === true &&
      !isStatusExpected(401, options?.expectedStatus)
    ) {
      const rawUnauthorizedUrl =
        typeof response.url === 'function' && response.url().trim() !== ''
          ? response.url()
          : resolvedUrl;
      const sanitizedUnauthorizedUrl = sanitizeUrl(rawUnauthorizedUrl);

      this.logger.warn(
        'Received 401 Unauthorized; refreshing auth token and retrying once',
        {
          metadata: {
            method,
            url: sanitizedUnauthorizedUrl,
            status: 401,
          },
        }
      );

      this.authProvider.invalidateToken?.();
      const refreshedHeaders = await this.buildRequestHeaders(
        perRequestHeaders,
        false,
        true,
        method,
        sanitizedResolvedUrl
      );
      const retryFetchOptions = buildPlaywrightFetchOptions(
        method,
        refreshedHeaders,
        effectiveTimeoutMs,
        options
      );

      response = await this.executeFetch(
        method,
        resolvedUrl,
        sanitizedResolvedUrl,
        retryFetchOptions,
        effectiveTimeoutMs,
        options?.signal
      );
    }

    const status = response.status();
    const statusText =
      typeof response.statusText === 'function' ? response.statusText() : '';
    const ok =
      typeof response.ok === 'function'
        ? response.ok()
        : status >= 200 && status < 300;
    const responseHeaders = cloneResponseHeaders(
      typeof response.headers === 'function' ? response.headers() : undefined
    );
    const rawResponseUrl =
      typeof response.url === 'function' && response.url().trim() !== ''
        ? response.url()
        : resolvedUrl;
    const sanitizedResponseUrl = sanitizeUrl(rawResponseUrl);

    const rawText = await this.readResponseText(
      response,
      method,
      sanitizedResponseUrl,
      effectiveTimeoutMs,
      options?.signal
    );

    assertExpectedStatus(status, options?.expectedStatus, {
      method,
      url: sanitizedResponseUrl,
      statusText,
      responseHeaders,
      rawText,
    });

    const parsedData = parseResponseBody<T>(
      rawText,
      responseHeaders,
      options?.responseType ?? 'auto',
      options?.validator !== undefined,
      {
        method,
        url: sanitizedResponseUrl,
        status,
      }
    );

    const data =
      options?.validator !== undefined
        ? validateApiResponsePayload(parsedData, options.validator, {
            method,
            url: sanitizedResponseUrl,
            status,
          })
        : parsedData;

    return {
      status,
      statusText,
      ok,
      headers: responseHeaders,
      data,
      rawText,
      url: sanitizedResponseUrl,
    };
  }
}

/**
 * Factory helper creating a configured {@link ApiClient} instance.
 *
 * @param options - Playwright `APIRequestContext`, logger, base URL, auth provider, timeouts, and defaults.
 * @returns Newly constructed {@link ApiClient} instance.
 * @throws {ScriptError} With code {@link ScriptErrorCode.FRAMEWORK_MISCONFIGURATION} or
 *   {@link ScriptErrorCode.CONFIG_INVALID} when constructor options are invalid.
 */
export function createApiClient(options: ApiClientOptions): ApiClient {
  return new ApiClient(options);
}
