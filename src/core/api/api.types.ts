import type { APIRequestContext, TestInfo } from '@playwright/test';
import type { RuntimeConfig } from '@config/index';
import type { ILogger } from '@core/logger';
import type { IAuthProvider } from '@utils/auth.types';
import type { DataSchemaValidator } from '@utils/dataLoader';

/**
 * Supported HTTP methods for API client requests.
 */
export type HttpMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'PATCH'
  | 'DELETE'
  | 'HEAD'
  | 'OPTIONS';

/**
 * Expected HTTP status rule: single status, allowed status list, or predicate (defaults to `200..299`).
 */
export type ExpectedStatus =
  | number
  | readonly number[]
  | ((status: number) => boolean);

/**
 * Native Playwright request options accepted by `APIRequestContext.fetch`.
 */
export type PlaywrightApiRequestOptions = NonNullable<
  Parameters<APIRequestContext['fetch']>[1]
>;

/**
 * Transient retry and exponential backoff configuration for HTTP API calls.
 */
export interface ApiRetryConfig {
  /** Enables transient retries when `true` (defaults to `false`). */
  readonly enabled?: boolean;
  /** Maximum attempts including initial call (`>= 1`, defaults to `3` when enabled). */
  readonly maxAttempts?: number;
  /** Initial backoff delay in ms (defaults to `200`). */
  readonly initialDelayMs?: number;
  /** Max backoff delay in ms (defaults to `5_000`). */
  readonly maxDelayMs?: number;
  /** Exponential backoff factor (`>= 1`, defaults to `2`). */
  readonly backoffFactor?: number;
  /** HTTP status codes eligible for retry (defaults to `[408, 429, 500, 502, 503, 504]`). */
  readonly retryOnStatuses?: readonly number[];
  /** Allows retrying non-idempotent methods (`POST`, `PATCH`) when `true` (defaults to `false`). */
  readonly retryNonIdempotent?: boolean;
}

/**
 * Per-request options combining Playwright transport settings with status validation,
 * schema validation, authentication, retry, and diagnostic options.
 *
 * @typeParam TResponse - Expected parsed response payload type.
 */
export interface ApiRequestOptions<TResponse = unknown> {
  /** Query parameters appended to the request URL. */
  readonly params?: PlaywrightApiRequestOptions['params'];
  /** Request-specific HTTP headers merged over client defaults and auth headers. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Raw string, buffer, or JSON-serializable request body payload. */
  readonly data?: PlaywrightApiRequestOptions['data'];
  /** URL-encoded form payload (`application/x-www-form-urlencoded`). */
  readonly form?: PlaywrightApiRequestOptions['form'];
  /** Multipart form-data payload (`multipart/form-data`). */
  readonly multipart?: PlaywrightApiRequestOptions['multipart'];
  /** Per-request timeout override in milliseconds. */
  readonly timeout?: number;
  /** Maximum number of automatic redirects (`0` disables redirects). */
  readonly maxRedirects?: number;
  /** Whether to ignore HTTPS certificate errors for this request. */
  readonly ignoreHTTPSErrors?: boolean;
  /** Optional `AbortSignal` to cancel the request and any scheduled retries. */
  readonly signal?: AbortSignal;
  /** Expected HTTP status code(s) or predicate (defaults to `2xx`). */
  readonly expectedStatus?: ExpectedStatus;
  /** Optional JSON contract validator (`TypeGuard<TResponse>` or `DataValidator<TResponse>`). */
  readonly validator?: DataSchemaValidator<TResponse>;
  /** Body parsing mode: `'auto'` (default), `'json'`, or `'text'`. */
  readonly responseType?: 'auto' | 'json' | 'text';
  /** Skips attaching `IAuthProvider` headers when `true` (defaults to `false`). */
  readonly skipAuth?: boolean;
  /** Forces 1 token refresh + retry on HTTP 401 when `authProvider` is present (defaults to client setting). */
  readonly refreshAuthOnUnauthorized?: boolean;
  /** Optional per-request transient retry settings. */
  readonly retry?: ApiRetryConfig;
  /** Optional operation label for logs and diagnostics. */
  readonly description?: string;
}

/**
 * Normalized, typed HTTP API response returned by {@link IApiClient} methods.
 *
 * @typeParam T - Expected parsed response payload type.
 */
export interface ApiResponse<T = unknown> {
  /** HTTP status code returned by the server. */
  readonly status: number;
  /** HTTP status text returned by the server. */
  readonly statusText: string;
  /** `true` when the HTTP status is within the `200..299` range. */
  readonly ok: boolean;
  /** Normalized response headers keyed by header name. */
  readonly headers: Readonly<Record<string, string>>;
  /** Parsed (and optionally schema-validated) response payload. */
  readonly data: T;
  /** Raw response body decoded as UTF-8 text. */
  readonly rawText: string;
  /** Total elapsed request duration in milliseconds (including retries when applicable). */
  readonly durationMs: number;
  /** Sanitized URL with sensitive query parameters/credentials masked. */
  readonly url: string;
}

/**
 * Configuration options for constructing an {@link IApiClient} instance.
 */
export interface ApiClientOptions {
  /** Underlying Playwright `APIRequestContext` used to execute HTTP requests. */
  readonly requestContext: APIRequestContext;
  /** Structured logger used for request, retry, and error diagnostics. */
  readonly logger: ILogger;
  /** Optional runtime configuration snapshot providing default base URL and timeouts. */
  readonly config?: RuntimeConfig;
  /** Base URL override (defaults to `config.apiBaseUrl`). */
  readonly baseUrl?: string;
  /** Optional authentication provider supplying token headers and 401 refresh support. */
  readonly authProvider?: IAuthProvider;
  /** Default HTTP headers included on every outgoing request. */
  readonly defaultHeaders?: Readonly<Record<string, string>>;
  /** Default request timeout in ms (defaults to `config.timeouts.apiMs`). */
  readonly timeoutMs?: number;
  /** Default retry configuration applied when not overridden per request. */
  readonly defaultRetry?: ApiRetryConfig;
  /** Automatically refresh token and retry once on 401 when `authProvider` is set (defaults to `true`). */
  readonly refreshAuthOnUnauthorized?: boolean;
  /** Disposes `requestContext` when `ApiClient.dispose()` is called (defaults to `false` for shared Playwright `{ request }`). */
  readonly ownsRequestContext?: boolean;
  /** Optional Playwright `TestInfo` subset used for attaching failure classification diagnostics. */
  readonly testInfo?: Pick<TestInfo, 'annotations' | 'attachments' | 'attach'>;
}

/**
 * Public contract for the framework's type-safe HTTP API client.
 */
export interface IApiClient {
  /**
   * Sends an HTTP `GET` request.
   *
   * @typeParam T - Expected parsed response payload type.
   * @param endpoint - Relative endpoint path or full URL.
   * @param options - Optional request parameters, headers, status rules, validator, and retries.
   * @returns Promise resolving to the typed {@link ApiResponse}.
   */
  get<T = unknown>(
    endpoint: string,
    options?: ApiRequestOptions<T>
  ): Promise<ApiResponse<T>>;

  /**
   * Sends an HTTP `POST` request.
   *
   * @typeParam T - Expected parsed response payload type.
   * @param endpoint - Relative endpoint path or full URL.
   * @param options - Optional payload, headers, status rules, validator, and retries.
   * @returns Promise resolving to the typed {@link ApiResponse}.
   */
  post<T = unknown>(
    endpoint: string,
    options?: ApiRequestOptions<T>
  ): Promise<ApiResponse<T>>;

  /**
   * Sends an HTTP `PUT` request.
   *
   * @typeParam T - Expected parsed response payload type.
   * @param endpoint - Relative endpoint path or full URL.
   * @param options - Optional payload, headers, status rules, validator, and retries.
   * @returns Promise resolving to the typed {@link ApiResponse}.
   */
  put<T = unknown>(
    endpoint: string,
    options?: ApiRequestOptions<T>
  ): Promise<ApiResponse<T>>;

  /**
   * Sends an HTTP `PATCH` request.
   *
   * @typeParam T - Expected parsed response payload type.
   * @param endpoint - Relative endpoint path or full URL.
   * @param options - Optional payload, headers, status rules, validator, and retries.
   * @returns Promise resolving to the typed {@link ApiResponse}.
   */
  patch<T = unknown>(
    endpoint: string,
    options?: ApiRequestOptions<T>
  ): Promise<ApiResponse<T>>;

  /**
   * Sends an HTTP `DELETE` request.
   *
   * @typeParam T - Expected parsed response payload type.
   * @param endpoint - Relative endpoint path or full URL.
   * @param options - Optional request parameters, headers, status rules, validator, and retries.
   * @returns Promise resolving to the typed {@link ApiResponse}.
   */
  delete<T = unknown>(
    endpoint: string,
    options?: ApiRequestOptions<T>
  ): Promise<ApiResponse<T>>;

  /**
   * Sends an HTTP request using an explicit {@link HttpMethod}.
   *
   * @typeParam T - Expected parsed response payload type.
   * @param method - HTTP method to execute.
   * @param endpoint - Relative endpoint path or full URL.
   * @param options - Optional payload, headers, status rules, validator, and retries.
   * @returns Promise resolving to the typed {@link ApiResponse}.
   */
  request<T = unknown>(
    method: HttpMethod,
    endpoint: string,
    options?: ApiRequestOptions<T>
  ): Promise<ApiResponse<T>>;

  /**
   * Releases underlying resources (disposing `requestContext` only when `ownsRequestContext` is `true`).
   */
  dispose(): Promise<void>;
}
