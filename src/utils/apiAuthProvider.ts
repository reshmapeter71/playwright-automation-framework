import type { APIRequestContext } from '@playwright/test';
import { getConfig } from '@config/index';
import {
  FeatureBugCode,
  FeatureBugError,
  ScriptError,
  ScriptErrorCode,
  isFrameworkError,
} from '@core/errors';
import type { ILogger } from '@core/logger/logger.types';
import { isPlainObject, joinUrl } from './helpers';
import { sanitizeUrl } from './sanitization';
import type {
  AuthCredentials,
  AuthHeaders,
  AuthTokenPayload,
  IAuthProvider,
} from './auth.types';

const DEFAULT_REFRESH_BUFFER_MS = 30_000;
const DEFAULT_HEADER_NAME = 'Authorization';
const DEFAULT_AUTH_TOKEN_TYPE = 'Bearer';
const DEFAULT_HTTP_METHOD = 'POST';

const TOKEN_FIELD_KEYS = ['access_token', 'token', 'accessToken', 'jwt'] as const;
const TOKEN_TYPE_KEYS = ['token_type', 'tokenType'] as const;
const EXPIRES_IN_KEYS = ['expires_in', 'expiresIn'] as const;
const EXPIRES_AT_KEYS = ['expires_at', 'expiresAt'] as const;
const REFRESH_TOKEN_KEYS = ['refresh_token', 'refreshToken'] as const;

const URL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/**
 * Extracts a normalized {@link AuthTokenPayload} from a parsed token endpoint response body.
 *
 * @param responseBody - Parsed JSON payload returned by the authentication endpoint.
 * @returns Normalized {@link AuthTokenPayload} containing at least a non-empty token string.
 */
export type TokenResponseExtractor = (responseBody: unknown) => AuthTokenPayload;

/**
 * Configuration options for {@link ApiAuthProvider}.
 */
export interface ApiAuthProviderOptions {
  /** Playwright `APIRequestContext` used for HTTP token requests when `fetchToken` is omitted. */
  readonly requestContext?: APIRequestContext;
  /** Optional base URL used to resolve a relative `tokenEndpoint` (defaults lazily to `getConfig().apiBaseUrl`). */
  readonly baseUrl?: string;
  /** Relative path or absolute `http:`/`https:` URL of the authentication token endpoint. */
  readonly tokenEndpoint?: string;
  /** Optional credentials serialized as the default JSON body when `requestBody` is omitted. */
  readonly credentials?: AuthCredentials;
  /** Optional explicit request payload sent instead of `credentials` when calling `tokenEndpoint`. */
  readonly requestBody?: unknown;
  /** HTTP method used when fetching from `tokenEndpoint` (defaults to `'POST'`). */
  readonly method?: 'POST' | 'GET' | 'PUT' | 'PATCH' | (string & {});
  /** Optional additional HTTP headers included on token endpoint requests. */
  readonly requestHeaders?: Readonly<Record<string, string>>;
  /** Optional custom token acquisition callback bypassing `requestContext.fetch`. */
  readonly fetchToken?: () => Promise<AuthTokenPayload>;
  /** Optional custom response extractor overriding {@link defaultTokenResponseExtractor}. */
  readonly extractTokenPayload?: TokenResponseExtractor;
  /** Header name produced by {@link ApiAuthProvider.getAuthHeaders} (defaults to `'Authorization'`). */
  readonly headerName?: string;
  /** Default scheme prefix when payload omits `tokenType` (`'Bearer'` for `'Authorization'`, `''` otherwise). */
  readonly defaultTokenType?: string;
  /** Proactive renewal buffer in milliseconds before `expiresAt` (defaults to `30_000`). */
  readonly refreshBufferMs?: number;
  /** Optional HTTP request timeout in milliseconds passed to `requestContext.fetch`. */
  readonly timeoutMs?: number;
  /** Optional structured logger; creates a child logger scoped to `'AUTH'` when supplied. */
  readonly logger?: ILogger;
}

/**
 * Reads the first own, non-nullish property matching `keys` from a plain record.
 */
function readFirstDefinedField(
  record: Record<string, unknown>,
  keys: readonly string[]
): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(record, key)) {
      const value = record[key];
      if (value !== undefined && value !== null) {
        return value;
      }
    }
  }
  return undefined;
}

/**
 * Checks whether a plain record directly exposes any supported token field.
 */
function hasAnyTokenField(record: Record<string, unknown>): boolean {
  return TOKEN_FIELD_KEYS.some(
    (key) =>
      Object.prototype.hasOwnProperty.call(record, key) &&
      record[key] !== undefined &&
      record[key] !== null
  );
}

/**
 * Reads an optional non-blank string field across candidate property names.
 */
function readOptionalNonEmptyString(
  record: Record<string, unknown>,
  keys: readonly string[]
): string | undefined {
  const rawValue = readFirstDefinedField(record, keys);
  if (typeof rawValue !== 'string') {
    return undefined;
  }

  const trimmed = rawValue.trim();
  return trimmed !== '' ? rawValue : undefined;
}

/**
 * Extracts an optional expiration epoch timestamp (ms) from `expires_at`/`expiresAt`
 * or `expires_in`/`expiresIn` fields.
 */
function extractExpiresAt(record: Record<string, unknown>): number | undefined {
  const rawExpiresAt = readFirstDefinedField(record, EXPIRES_AT_KEYS);
  if (rawExpiresAt !== undefined) {
    if (typeof rawExpiresAt === 'number') {
      if (!Number.isFinite(rawExpiresAt)) {
        throw new FeatureBugError(
          'Authentication response contained a non-finite "expiresAt" timestamp.',
          { code: FeatureBugCode.CONTRACT_MISMATCH }
        );
      }
      return rawExpiresAt;
    }

    if (typeof rawExpiresAt === 'string') {
      const trimmed = rawExpiresAt.trim();
      if (trimmed === '') {
        throw new FeatureBugError(
          'Authentication response contained a blank "expiresAt" timestamp.',
          { code: FeatureBugCode.CONTRACT_MISMATCH }
        );
      }

      const parsedMs = Date.parse(trimmed);
      if (!Number.isFinite(parsedMs)) {
        throw new FeatureBugError(
          'Authentication response contained an unparseable "expiresAt" timestamp.',
          { code: FeatureBugCode.CONTRACT_MISMATCH }
        );
      }
      return parsedMs;
    }

    throw new FeatureBugError(
      'Authentication response contained an invalid "expiresAt" value type.',
      {
        code: FeatureBugCode.CONTRACT_MISMATCH,
        details: { receivedType: typeof rawExpiresAt },
      }
    );
  }

  const rawExpiresIn = readFirstDefinedField(record, EXPIRES_IN_KEYS);
  if (rawExpiresIn !== undefined) {
    if (typeof rawExpiresIn !== 'number' || !Number.isFinite(rawExpiresIn)) {
      throw new FeatureBugError(
        'Authentication response contained an invalid "expiresIn" duration.',
        {
          code: FeatureBugCode.CONTRACT_MISMATCH,
          details: { receivedType: typeof rawExpiresIn },
        }
      );
    }

    return Date.now() + rawExpiresIn * 1000;
  }

  return undefined;
}

/**
 * Validates that an absolute URL uses `http:` or `https:` and has a valid host.
 */
function validateHttpUrl(rawUrl: string, fieldName: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (error: unknown) {
    throw new ScriptError(
      `Invalid ${fieldName} URL "${sanitizeUrl(rawUrl)}": must be a valid HTTP(S) URL.`,
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        context: {
          field: fieldName,
          url: sanitizeUrl(rawUrl),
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
      `Invalid ${fieldName} URL "${sanitizeUrl(rawUrl)}": only http:// and https:// URLs are supported.`,
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        context: {
          field: fieldName,
          url: sanitizeUrl(rawUrl),
          protocol: parsed.protocol,
        },
      }
    );
  }

  return parsed;
}

/**
 * Validates and freezes a normalized {@link AuthTokenPayload}.
 */
function normalizeAndFreezePayload(payload: AuthTokenPayload): AuthTokenPayload {
  if (
    payload === null ||
    typeof payload !== 'object' ||
    typeof payload.token !== 'string' ||
    payload.token.trim() === ''
  ) {
    throw new FeatureBugError(
      'Authentication token payload must contain a non-empty string token.',
      { code: FeatureBugCode.CONTRACT_MISMATCH }
    );
  }

  if (
    payload.expiresAt !== undefined &&
    (typeof payload.expiresAt !== 'number' || !Number.isFinite(payload.expiresAt))
  ) {
    throw new FeatureBugError(
      'Authentication token payload contained a non-finite "expiresAt" timestamp.',
      { code: FeatureBugCode.CONTRACT_MISMATCH }
    );
  }

  const normalizedTokenType =
    typeof payload.tokenType === 'string' && payload.tokenType.trim() !== ''
      ? payload.tokenType.trim()
      : payload.tokenType === ''
        ? ''
        : undefined;

  const normalizedRefreshToken =
    typeof payload.refreshToken === 'string' && payload.refreshToken.trim() !== ''
      ? payload.refreshToken
      : undefined;

  return Object.freeze({
    token: payload.token,
    ...(normalizedTokenType !== undefined ? { tokenType: normalizedTokenType } : {}),
    ...(payload.expiresAt !== undefined ? { expiresAt: payload.expiresAt } : {}),
    ...(normalizedRefreshToken !== undefined
      ? { refreshToken: normalizedRefreshToken }
      : {}),
  });
}

/**
 * Formats an authorization header value while avoiding duplicate scheme prefixes.
 */
function formatHeaderValue(token: string, scheme: string): string {
  const trimmedScheme = scheme.trim();
  if (trimmedScheme === '') {
    return token;
  }

  const lowerPrefix = `${trimmedScheme.toLowerCase()} `;
  if (token.slice(0, lowerPrefix.length).toLowerCase() === lowerPrefix) {
    return token;
  }

  return `${trimmedScheme} ${token}`;
}

/**
 * Copies and validates optional request headers into an immutable record.
 */
function normalizeRequestHeaders(
  headers: Readonly<Record<string, string>> | undefined
): Readonly<Record<string, string>> | undefined {
  if (headers === undefined) {
    return undefined;
  }

  if (!isPlainObject(headers)) {
    throw new ScriptError(
      'Invalid ApiAuthProvider configuration: "requestHeaders" must be a plain key-value object.',
      { code: ScriptErrorCode.CONFIG_INVALID }
    );
  }

  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value !== 'string') {
      throw new ScriptError(
        `Invalid ApiAuthProvider configuration: header "${key}" value must be a string.`,
        {
          code: ScriptErrorCode.CONFIG_INVALID,
          context: { headerName: key },
        }
      );
    }
    normalized[key] = value;
  }

  return Object.freeze(normalized);
}

/**
 * Default {@link TokenResponseExtractor} handling common REST and OAuth token payloads,
 * including single-level `{ data: { ... } }` envelopes.
 *
 * Supports `access_token | token | accessToken | jwt` (non-empty string),
 * `token_type | tokenType`, `expires_in | expiresIn` (seconds),
 * `expires_at | expiresAt` (epoch milliseconds or ISO-8601 string), and
 * `refresh_token | refreshToken`.
 *
 * @param responseBody - Parsed JSON response payload from an authentication endpoint.
 * @returns Normalized {@link AuthTokenPayload}.
 * @throws {FeatureBugError} With code {@link FeatureBugCode.CONTRACT_MISMATCH} when the response
 *   shape or required token field is missing or invalid.
 */
export function defaultTokenResponseExtractor(
  responseBody: unknown
): AuthTokenPayload {
  if (!isPlainObject(responseBody)) {
    throw new FeatureBugError(
      'Authentication response body must be a JSON object.',
      {
        code: FeatureBugCode.CONTRACT_MISMATCH,
        details: {
          receivedType: responseBody === null ? 'null' : typeof responseBody,
        },
      }
    );
  }

  const candidate =
    !hasAnyTokenField(responseBody) && isPlainObject(responseBody.data)
      ? responseBody.data
      : responseBody;

  const rawToken = readFirstDefinedField(candidate, TOKEN_FIELD_KEYS);
  if (typeof rawToken !== 'string' || rawToken.trim() === '') {
    throw new FeatureBugError(
      'Authentication response did not contain a valid non-empty token field.',
      { code: FeatureBugCode.CONTRACT_MISMATCH }
    );
  }

  const rawTokenType = readOptionalNonEmptyString(candidate, TOKEN_TYPE_KEYS);
  const tokenType = rawTokenType?.trim();
  const expiresAt = extractExpiresAt(candidate);
  const refreshToken = readOptionalNonEmptyString(candidate, REFRESH_TOKEN_KEYS);

  return {
    token: rawToken,
    ...(tokenType !== undefined ? { tokenType } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(refreshToken !== undefined ? { refreshToken } : {}),
  };
}

/**
 * Reusable {@link IAuthProvider} implementation supporting Playwright HTTP token acquisition,
 * custom token fetcher callbacks, proactive expiry buffering, single-flight refresh coalescing,
 * and generation-safe cache invalidation.
 */
export class ApiAuthProvider implements IAuthProvider {
  private readonly requestContext: APIRequestContext | undefined;
  private readonly baseUrl: string | undefined;
  private readonly tokenEndpoint: string | undefined;
  private readonly credentials: AuthCredentials | undefined;
  private readonly requestBody: unknown;
  private readonly method: string;
  private readonly requestHeaders: Readonly<Record<string, string>> | undefined;
  private readonly fetchTokenFn: (() => Promise<AuthTokenPayload>) | undefined;
  private readonly extractTokenPayloadFn: TokenResponseExtractor;
  private readonly headerName: string;
  private readonly defaultTokenType: string;
  private readonly refreshBufferMs: number;
  private readonly timeoutMs: number | undefined;
  private readonly logger: ILogger | undefined;

  private cachedPayload: AuthTokenPayload | null = null;
  private inFlightRefresh: Promise<AuthTokenPayload> | null = null;
  private generation = 0;

  /**
   * Creates a validated {@link ApiAuthProvider} instance.
   *
   * @param options - HTTP endpoint, custom fetcher, caching, header, and logging options.
   * @throws {ScriptError} With code {@link ScriptErrorCode.FRAMEWORK_MISCONFIGURATION} or
   *   {@link ScriptErrorCode.CONFIG_INVALID} when required options or numeric bounds are invalid.
   */
  constructor(options: ApiAuthProviderOptions) {
    if (options === null || options === undefined || typeof options !== 'object') {
      throw new ScriptError(
        'ApiAuthProvider requires a valid options object.',
        { code: ScriptErrorCode.FRAMEWORK_MISCONFIGURATION }
      );
    }

    if (
      options.fetchToken !== undefined &&
      typeof options.fetchToken !== 'function'
    ) {
      throw new ScriptError(
        'Invalid ApiAuthProvider configuration: "fetchToken" must be a function.',
        { code: ScriptErrorCode.FRAMEWORK_MISCONFIGURATION }
      );
    }

    const hasFetchToken = typeof options.fetchToken === 'function';
    const trimmedEndpoint =
      typeof options.tokenEndpoint === 'string'
        ? options.tokenEndpoint.trim()
        : '';

    if (!hasFetchToken) {
      if (
        options.requestContext === undefined ||
        options.requestContext === null ||
        typeof options.requestContext.fetch !== 'function'
      ) {
        throw new ScriptError(
          'ApiAuthProvider requires either "fetchToken" or a valid "requestContext".',
          { code: ScriptErrorCode.FRAMEWORK_MISCONFIGURATION }
        );
      }

      if (trimmedEndpoint === '') {
        throw new ScriptError(
          'ApiAuthProvider requires a non-empty "tokenEndpoint" when "fetchToken" is not provided.',
          { code: ScriptErrorCode.FRAMEWORK_MISCONFIGURATION }
        );
      }
    }

    if (
      options.extractTokenPayload !== undefined &&
      typeof options.extractTokenPayload !== 'function'
    ) {
      throw new ScriptError(
        'Invalid ApiAuthProvider configuration: "extractTokenPayload" must be a function.',
        { code: ScriptErrorCode.FRAMEWORK_MISCONFIGURATION }
      );
    }

    const refreshBufferMs = options.refreshBufferMs ?? DEFAULT_REFRESH_BUFFER_MS;
    if (
      typeof refreshBufferMs !== 'number' ||
      !Number.isFinite(refreshBufferMs) ||
      refreshBufferMs < 0
    ) {
      throw new ScriptError(
        `Invalid ApiAuthProvider configuration: "refreshBufferMs" must be a finite number >= 0 (received ${String(refreshBufferMs)}).`,
        {
          code: ScriptErrorCode.CONFIG_INVALID,
          context: { refreshBufferMs },
        }
      );
    }

    if (options.timeoutMs !== undefined) {
      if (
        typeof options.timeoutMs !== 'number' ||
        !Number.isFinite(options.timeoutMs) ||
        options.timeoutMs <= 0
      ) {
        throw new ScriptError(
          `Invalid ApiAuthProvider configuration: "timeoutMs" must be a finite number > 0 (received ${String(options.timeoutMs)}).`,
          {
            code: ScriptErrorCode.CONFIG_INVALID,
            context: { timeoutMs: options.timeoutMs },
          }
        );
      }
    }

    const rawHeaderName = options.headerName ?? DEFAULT_HEADER_NAME;
    if (typeof rawHeaderName !== 'string' || rawHeaderName.trim() === '') {
      throw new ScriptError(
        'Invalid ApiAuthProvider configuration: "headerName" must be a non-blank string.',
        { code: ScriptErrorCode.CONFIG_INVALID }
      );
    }
    const headerName = rawHeaderName.trim();

    if (
      options.defaultTokenType !== undefined &&
      typeof options.defaultTokenType !== 'string'
    ) {
      throw new ScriptError(
        'Invalid ApiAuthProvider configuration: "defaultTokenType" must be a string.',
        { code: ScriptErrorCode.CONFIG_INVALID }
      );
    }

    const defaultTokenType =
      options.defaultTokenType !== undefined
        ? options.defaultTokenType.trim()
        : headerName.toLowerCase() === DEFAULT_HEADER_NAME.toLowerCase()
          ? DEFAULT_AUTH_TOKEN_TYPE
          : '';

    const rawMethod = options.method ?? DEFAULT_HTTP_METHOD;
    if (typeof rawMethod !== 'string' || rawMethod.trim() === '') {
      throw new ScriptError(
        'Invalid ApiAuthProvider configuration: "method" must be a non-blank string.',
        { code: ScriptErrorCode.CONFIG_INVALID }
      );
    }

    let normalizedBaseUrl: string | undefined;
    if (options.baseUrl !== undefined) {
      if (typeof options.baseUrl !== 'string' || options.baseUrl.trim() === '') {
        throw new ScriptError(
          'Invalid ApiAuthProvider configuration: "baseUrl" must be a non-blank string when provided.',
          { code: ScriptErrorCode.CONFIG_INVALID }
        );
      }
      normalizedBaseUrl = options.baseUrl.trim();
    }

    this.requestContext = options.requestContext;
    this.baseUrl = normalizedBaseUrl;
    this.tokenEndpoint = trimmedEndpoint !== '' ? trimmedEndpoint : undefined;
    this.credentials = options.credentials;
    this.requestBody = options.requestBody;
    this.method = rawMethod.trim().toUpperCase();
    this.requestHeaders = normalizeRequestHeaders(options.requestHeaders);
    this.fetchTokenFn = options.fetchToken;
    this.extractTokenPayloadFn =
      options.extractTokenPayload ?? defaultTokenResponseExtractor;
    this.headerName = headerName;
    this.defaultTokenType = defaultTokenType;
    this.refreshBufferMs = refreshBufferMs;
    this.timeoutMs = options.timeoutMs;
    this.logger = options.logger?.child('AUTH');
  }

  /**
   * Returns an active raw authentication token, reusing the cached token when still valid
   * outside the configured {@link ApiAuthProviderOptions.refreshBufferMs} window.
   *
   * Concurrent calls coalesce into a single in-flight token request.
   *
   * @param forceRefresh - When `true`, bypasses cached token state and requests a fresh token.
   * @returns Promise resolving to the active raw token string.
   * @throws {ScriptError} When configuration, URL resolution, or token transport fails.
   * @throws {FeatureBugError} When the token endpoint returns a non-2xx status or invalid contract payload.
   */
  async getToken(forceRefresh = false): Promise<string> {
    const payload = await this.resolveTokenPayload(Boolean(forceRefresh));
    return payload.token;
  }

  /**
   * Builds a frozen read-only authentication header map using `payload.tokenType ?? defaultTokenType`.
   *
   * @param forceRefresh - When `true`, forces token renewal before constructing headers.
   * @returns Promise resolving to a frozen {@link AuthHeaders} record.
   * @throws {ScriptError} When configuration, URL resolution, or token transport fails.
   * @throws {FeatureBugError} When the token endpoint returns a non-2xx status or invalid contract payload.
   */
  async getAuthHeaders(forceRefresh = false): Promise<AuthHeaders> {
    const payload = await this.resolveTokenPayload(Boolean(forceRefresh));
    const scheme = payload.tokenType ?? this.defaultTokenType;
    const headerValue = formatHeaderValue(payload.token, scheme);

    return Object.freeze({
      [this.headerName]: headerValue,
    });
  }

  /**
   * Clears cached and in-flight token references and advances the cache generation counter
   * so any still-pending older refresh cannot repopulate the cache.
   */
  invalidateToken(): void {
    this.cachedPayload = null;
    this.inFlightRefresh = null;
    this.generation += 1;

    this.logger?.debug('Invalidated cached authentication token.', {
      metadata: { generation: this.generation },
    });
  }

  /**
   * Returns a sanitized metadata summary safe for logs, reports, and JSON serialization.
   * Never exposes credentials, request bodies, headers, or tokens.
   *
   * @returns Read-only provider configuration and cache-state snapshot.
   */
  toJSON(): Readonly<{
    readonly mode: 'custom' | 'http';
    readonly headerName: string;
    readonly defaultTokenType: string;
    readonly method?: string;
    readonly tokenEndpoint?: string;
    readonly baseUrl?: string;
    readonly refreshBufferMs: number;
    readonly timeoutMs?: number;
    readonly hasCachedToken: boolean;
    readonly cachedTokenExpiresAt?: number;
  }> {
    return {
      mode: this.fetchTokenFn !== undefined ? 'custom' : 'http',
      headerName: this.headerName,
      defaultTokenType: this.defaultTokenType,
      ...(this.fetchTokenFn === undefined ? { method: this.method } : {}),
      ...(this.tokenEndpoint !== undefined
        ? { tokenEndpoint: sanitizeUrl(this.tokenEndpoint) }
        : {}),
      ...(this.baseUrl !== undefined
        ? { baseUrl: sanitizeUrl(this.baseUrl) }
        : {}),
      refreshBufferMs: this.refreshBufferMs,
      ...(this.timeoutMs !== undefined ? { timeoutMs: this.timeoutMs } : {}),
      hasCachedToken: this.cachedPayload !== null,
      ...(this.cachedPayload?.expiresAt !== undefined
        ? { cachedTokenExpiresAt: this.cachedPayload.expiresAt }
        : {}),
    };
  }

  private isTokenValid(payload: AuthTokenPayload): boolean {
    if (payload.expiresAt === undefined) {
      return true;
    }
    return Date.now() + this.refreshBufferMs < payload.expiresAt;
  }

  private async resolveTokenPayload(
    forceRefresh: boolean
  ): Promise<AuthTokenPayload> {
    if (this.inFlightRefresh !== null) {
      return this.inFlightRefresh;
    }

    if (
      !forceRefresh &&
      this.cachedPayload !== null &&
      this.isTokenValid(this.cachedPayload)
    ) {
      this.logger?.debug('Reusing cached authentication token.', {
        metadata: {
          hasExpiry: this.cachedPayload.expiresAt !== undefined,
        },
      });
      return this.cachedPayload;
    }

    const startGeneration = this.generation;
    let refreshPromise: Promise<AuthTokenPayload> | null = null;
    refreshPromise = (async (): Promise<AuthTokenPayload> => {
      try {
        const payload = await this.acquireTokenPayload(forceRefresh);
        if (this.generation === startGeneration) {
          this.cachedPayload = payload;
        }
        return payload;
      } finally {
        if (
          this.generation === startGeneration &&
          this.inFlightRefresh === refreshPromise
        ) {
          this.inFlightRefresh = null;
        }
      }
    })();

    this.inFlightRefresh = refreshPromise;
    return refreshPromise;
  }

  private async acquireTokenPayload(
    forceRefresh: boolean
  ): Promise<AuthTokenPayload> {
    if (this.fetchTokenFn !== undefined) {
      return this.fetchTokenViaCallback(forceRefresh);
    }
    return this.fetchTokenOverHttp(forceRefresh);
  }

  private async fetchTokenViaCallback(
    forceRefresh: boolean
  ): Promise<AuthTokenPayload> {
    if (this.fetchTokenFn === undefined) {
      throw new ScriptError(
        'ApiAuthProvider custom fetchToken callback is unavailable.',
        { code: ScriptErrorCode.FRAMEWORK_MISCONFIGURATION }
      );
    }

    this.logger?.debug('Requesting authentication token via custom provider.', {
      metadata: {
        mode: 'custom',
        forceRefresh,
      },
    });

    let rawPayload: AuthTokenPayload;
    try {
      rawPayload = await this.fetchTokenFn();
    } catch (error: unknown) {
      this.logger?.error('Custom authentication provider failed.', {
        metadata: { mode: 'custom' },
      });

      if (isFrameworkError(error)) {
        throw error;
      }

      throw new ScriptError(
        'Failed to acquire authentication token via custom fetchToken provider.',
        {
          code: ScriptErrorCode.ACTION_EXECUTION_FAILED,
          cause: error,
        }
      );
    }

    const normalized = normalizeAndFreezePayload(rawPayload);
    this.logger?.info('Acquired authentication token.', {
      metadata: {
        mode: 'custom',
        hasExpiry: normalized.expiresAt !== undefined,
      },
    });
    return normalized;
  }

  private resolveTokenUrl(): string {
    const rawEndpoint = this.tokenEndpoint;
    if (rawEndpoint === undefined || rawEndpoint === '') {
      throw new ScriptError(
        'ApiAuthProvider requires a non-empty "tokenEndpoint" for HTTP authentication.',
        { code: ScriptErrorCode.FRAMEWORK_MISCONFIGURATION }
      );
    }

    if (URL_SCHEME_PATTERN.test(rawEndpoint)) {
      validateHttpUrl(rawEndpoint, 'tokenEndpoint');
      return rawEndpoint;
    }

    const rawBaseUrl = this.baseUrl ?? getConfig().apiBaseUrl;
    validateHttpUrl(rawBaseUrl, 'baseUrl');

    const resolvedUrl = joinUrl(rawBaseUrl, rawEndpoint);
    validateHttpUrl(resolvedUrl, 'tokenEndpoint');
    return resolvedUrl;
  }

  private buildRequestBody(): unknown {
    if (this.requestBody !== undefined) {
      return this.requestBody;
    }

    if (this.credentials === undefined) {
      return undefined;
    }

    return {
      username: this.credentials.username,
      password: this.credentials.password,
      ...(this.credentials.tenantId !== undefined
        ? { tenantId: this.credentials.tenantId }
        : {}),
      ...(this.credentials.extra ?? {}),
    };
  }

  private async fetchTokenOverHttp(
    forceRefresh: boolean
  ): Promise<AuthTokenPayload> {
    if (this.requestContext === undefined) {
      throw new ScriptError(
        'ApiAuthProvider requires "requestContext" for HTTP authentication.',
        { code: ScriptErrorCode.FRAMEWORK_MISCONFIGURATION }
      );
    }

    const resolvedUrl = this.resolveTokenUrl();
    const safeUrl = sanitizeUrl(resolvedUrl);

    this.logger?.debug('Requesting authentication token.', {
      metadata: {
        mode: 'http',
        method: this.method,
        url: safeUrl,
        forceRefresh,
      },
    });

    const body = this.buildRequestBody();
    const fetchOptions: {
      method: string;
      headers?: { [key: string]: string };
      data?: unknown;
      timeout?: number;
    } = {
      method: this.method,
      ...(this.requestHeaders !== undefined
        ? { headers: { ...this.requestHeaders } }
        : {}),
      ...(body !== undefined ? { data: body } : {}),
      ...(this.timeoutMs !== undefined ? { timeout: this.timeoutMs } : {}),
    };

    let response;
    try {
      response = await this.requestContext.fetch(resolvedUrl, fetchOptions);
    } catch (error: unknown) {
      this.logger?.error('Authentication HTTP request failed.', {
        metadata: {
          mode: 'http',
          method: this.method,
          url: safeUrl,
        },
      });

      if (isFrameworkError(error)) {
        throw error;
      }

      throw new ScriptError(
        `Authentication request to "${safeUrl}" failed.`,
        {
          code: ScriptErrorCode.ACTION_EXECUTION_FAILED,
          context: {
            url: safeUrl,
            method: this.method,
          },
          cause: error,
        }
      );
    }

    const status = response.status();
    const isOk =
      typeof response.ok === 'function'
        ? response.ok()
        : status >= 200 && status < 300;

    if (!isOk) {
      this.logger?.error('Authentication endpoint returned non-2xx status.', {
        metadata: {
          mode: 'http',
          method: this.method,
          url: safeUrl,
          status,
        },
      });

      throw new FeatureBugError(
        `Authentication request to "${safeUrl}" returned unexpected HTTP status ${status}.`,
        {
          code: FeatureBugCode.UNEXPECTED_HTTP_STATUS,
          context: {
            url: safeUrl,
            method: this.method,
            status,
          },
        }
      );
    }

    let responseBody: unknown;
    try {
      responseBody = await response.json();
    } catch {
      this.logger?.error('Authentication endpoint returned invalid JSON.', {
        metadata: {
          mode: 'http',
          method: this.method,
          url: safeUrl,
          status,
        },
      });

      throw new FeatureBugError(
        `Authentication response from "${safeUrl}" did not contain valid JSON.`,
        {
          code: FeatureBugCode.CONTRACT_MISMATCH,
          context: {
            url: safeUrl,
            method: this.method,
            status,
          },
        }
      );
    }

    let extractedPayload: AuthTokenPayload;
    try {
      extractedPayload = this.extractTokenPayloadFn(responseBody);
    } catch (error: unknown) {
      this.logger?.error('Authentication response payload extraction failed.', {
        metadata: {
          mode: 'http',
          method: this.method,
          url: safeUrl,
          status,
        },
      });

      if (isFrameworkError(error)) {
        throw error;
      }

      throw new FeatureBugError(
        `Failed to extract token payload from authentication response at "${safeUrl}".`,
        {
          code: FeatureBugCode.CONTRACT_MISMATCH,
          context: {
            url: safeUrl,
            method: this.method,
            status,
          },
        }
      );
    }

    const normalized = normalizeAndFreezePayload(extractedPayload);
    this.logger?.info('Acquired authentication token.', {
      metadata: {
        mode: 'http',
        method: this.method,
        url: safeUrl,
        status,
        hasExpiry: normalized.expiresAt !== undefined,
      },
    });
    return normalized;
  }
}
