import { ScriptError, ScriptErrorCode } from '@core/errors';
import type { AuthHeaders, IAuthProvider } from './auth.types';

const PROVIDER_NAME = 'StaticTokenAuthProvider' as const;
const DEFAULT_HEADER_NAME = 'Authorization' as const;
const DEFAULT_TOKEN_TYPE = 'Bearer' as const;

/**
 * Configuration options for {@link StaticTokenAuthProvider}.
 */
export interface StaticTokenAuthProviderOptions {
  /**
   * Static authentication token or API key.
   *
   * Surrounding whitespace is trimmed during provider construction while internal
   * characters are preserved verbatim.
   */
  readonly token: string;
  /** HTTP or WebSocket handshake header name receiving the credential (defaults to `'Authorization'`). */
  readonly headerName?: string;
  /**
   * Optional authorization scheme prefix prepended before the token (e.g., `'Bearer'`, `'Basic'`, or `''`).
   *
   * Defaults to `'Bearer'` when `headerName` resolves to `'Authorization'` (case-insensitive),
   * or `''` for custom header names.
   */
  readonly tokenType?: 'Bearer' | 'Basic' | '' | (string & {});
  /** Optional static headers merged into the output of {@link StaticTokenAuthProvider.getAuthHeaders}. */
  readonly extraHeaders?: Readonly<Record<string, string>>;
}

/**
 * Validates and trims the static token without exposing raw secret content in thrown errors.
 */
function resolveToken(rawToken: unknown, headerNameForContext: string): string {
  if (typeof rawToken !== 'string' || rawToken.trim() === '') {
    throw new ScriptError(
      'StaticTokenAuthProvider requires a non-empty authentication token.',
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        context: {
          provider: PROVIDER_NAME,
          field: 'token',
          headerName: headerNameForContext,
          hasToken: false,
        },
      }
    );
  }

  return rawToken.trim();
}

/**
 * Resolves and validates the target authentication header name, defaulting to `'Authorization'`.
 */
function resolveHeaderName(rawHeaderName: unknown): string {
  if (rawHeaderName === undefined) {
    return DEFAULT_HEADER_NAME;
  }

  if (typeof rawHeaderName !== 'string' || rawHeaderName.trim() === '') {
    throw new ScriptError(
      'StaticTokenAuthProvider requires a non-empty headerName.',
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        context: {
          provider: PROVIDER_NAME,
          field: 'headerName',
        },
      }
    );
  }

  return rawHeaderName.trim();
}

/**
 * Resolves the optional token scheme prefix from `options.tokenType` and `headerName`.
 */
function resolveTokenType(
  rawTokenType: unknown,
  resolvedHeaderName: string
): string {
  if (rawTokenType === undefined) {
    return resolvedHeaderName.toLowerCase() === 'authorization'
      ? DEFAULT_TOKEN_TYPE
      : '';
  }

  if (typeof rawTokenType !== 'string') {
    throw new ScriptError(
      'StaticTokenAuthProvider tokenType must be a string when provided.',
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        context: {
          provider: PROVIDER_NAME,
          field: 'tokenType',
          headerName: resolvedHeaderName,
        },
      }
    );
  }

  return rawTokenType.trim();
}

/**
 * Checks whether an unknown value is a plain object record (`Object.prototype` or `null` prototype).
 */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Defines an enumerable own header property safely without triggering `__proto__` prototype mutation.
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
 * Creates a frozen defensive copy of optional extra headers after validating keys and string values.
 */
function cloneExtraHeaders(
  extraHeaders: unknown
): Readonly<Record<string, string>> {
  if (extraHeaders === undefined) {
    return Object.freeze({});
  }

  if (!isPlainRecord(extraHeaders)) {
    throw new ScriptError(
      'StaticTokenAuthProvider extraHeaders must be a plain key-value record.',
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        context: {
          provider: PROVIDER_NAME,
          field: 'extraHeaders',
        },
      }
    );
  }

  const cloned: Record<string, string> = {};
  for (const [rawKey, value] of Object.entries(extraHeaders)) {
    const trimmedKey = rawKey.trim();
    if (trimmedKey === '') {
      throw new ScriptError(
        'StaticTokenAuthProvider extraHeaders cannot contain an empty header name.',
        {
          code: ScriptErrorCode.INVALID_TEST_DATA,
          context: {
            provider: PROVIDER_NAME,
            field: 'extraHeaders',
          },
        }
      );
    }

    if (typeof value !== 'string') {
      throw new ScriptError(
        `StaticTokenAuthProvider extraHeaders value for "${trimmedKey}" must be a string.`,
        {
          code: ScriptErrorCode.INVALID_TEST_DATA,
          context: {
            provider: PROVIDER_NAME,
            field: 'extraHeaders',
            headerKey: trimmedKey,
          },
        }
      );
    }

    defineHeaderProperty(cloned, trimmedKey, value);
  }

  return Object.freeze(cloned);
}

/**
 * Authentication provider backed by a static, pre-configured token or API key.
 *
 * Surrounding whitespace on the supplied `token` is trimmed upon construction while
 * internal characters are preserved verbatim. Raw token material is kept in a private
 * field and omitted from {@link toJSON} output.
 */
export class StaticTokenAuthProvider implements IAuthProvider {
  /** Resolved HTTP or WebSocket header name receiving the formatted credential. */
  readonly headerName: string;
  /** Resolved authorization scheme prefix (e.g., `'Bearer'`, `'Basic'`, or `''`). */
  readonly tokenType: string;

  #token: string;
  #extraHeaders: Readonly<Record<string, string>>;

  /**
   * Creates a new {@link StaticTokenAuthProvider}.
   *
   * @param options - Static token, optional header name, token scheme prefix, and extra headers.
   * @throws {ScriptError} With code {@link ScriptErrorCode.INVALID_TEST_DATA} when `token`,
   *   `headerName`, `tokenType`, or `extraHeaders` is invalid.
   */
  constructor(options: StaticTokenAuthProviderOptions) {
    if (options === null || typeof options !== 'object') {
      throw new ScriptError(
        'StaticTokenAuthProvider requires an options object with a non-empty token.',
        {
          code: ScriptErrorCode.INVALID_TEST_DATA,
          context: {
            provider: PROVIDER_NAME,
          },
        }
      );
    }

    const safeHeaderNameForContext =
      typeof options.headerName === 'string' && options.headerName.trim() !== ''
        ? options.headerName.trim()
        : DEFAULT_HEADER_NAME;

    this.#token = resolveToken(options.token, safeHeaderNameForContext);
    this.headerName = resolveHeaderName(options.headerName);
    this.tokenType = resolveTokenType(options.tokenType, this.headerName);
    this.#extraHeaders = cloneExtraHeaders(options.extraHeaders);
  }

  /**
   * Returns the validated static token string.
   *
   * Surrounding whitespace was trimmed during construction; internal characters are preserved verbatim.
   *
   * @param _forceRefresh - Ignored because static tokens do not refresh.
   * @returns Promise resolving to the static token string.
   */
  getToken(_forceRefresh?: boolean): Promise<string> {
    return Promise.resolve(this.#token);
  }

  /**
   * Builds a frozen read-only header map containing merged `extraHeaders` and the formatted auth header.
   *
   * Any entry in `extraHeaders` whose name matches {@link headerName} case-insensitively is excluded
   * before setting `[headerName]` to prevent duplicate casing collisions.
   *
   * @param _forceRefresh - Ignored because static tokens do not refresh.
   * @returns Promise resolving to a frozen {@link AuthHeaders} record.
   */
  getAuthHeaders(_forceRefresh?: boolean): Promise<AuthHeaders> {
    const headers: Record<string, string> = {};
    const targetHeaderLower = this.headerName.toLowerCase();

    for (const [key, value] of Object.entries(this.#extraHeaders)) {
      if (key.toLowerCase() !== targetHeaderLower) {
        defineHeaderProperty(headers, key, value);
      }
    }

    const authHeaderValue =
      this.tokenType !== '' ? `${this.tokenType} ${this.#token}` : this.#token;

    defineHeaderProperty(headers, this.headerName, authHeaderValue);

    return Promise.resolve(Object.freeze(headers));
  }

  /**
   * No-op for static tokens; satisfies {@link IAuthProvider.invalidateToken}.
   */
  invalidateToken(): void {
    // Static tokens hold no refreshable or cached state to clear.
  }

  /**
   * Returns a redacted, JSON-safe metadata snapshot without exposing the raw token.
   *
   * @returns Sanitized provider descriptor suitable for structured logs and diagnostics.
   */
  toJSON(): Record<string, unknown> {
    return {
      provider: PROVIDER_NAME,
      headerName: this.headerName,
      tokenType: this.tokenType,
      hasToken: true,
    };
  }
}
