/**
 * Credentials payload supplied to an authentication provider.
 */
export interface AuthCredentials {
  /** Account username, email, or service principal identifier. */
  readonly username: string;
  /** Account password or client secret. */
  readonly password: string;
  /** Optional tenant, organization, or workspace identifier. */
  readonly tenantId?: string;
  /** Optional provider-specific parameters (e.g., `scope`, `audience`, or `grant_type`). */
  readonly extra?: Readonly<Record<string, string>>;
}

/**
 * Normalized token payload returned by authentication flows or token endpoints.
 */
export interface AuthTokenPayload {
  /** Raw authentication token string. */
  readonly token: string;
  /** Optional authorization scheme prefix (typically `'Bearer'` or `'Basic'`). */
  readonly tokenType?: 'Bearer' | 'Basic' | (string & {});
  /** Optional token expiration timestamp as Unix epoch time in milliseconds. */
  readonly expiresAt?: number;
  /** Optional refresh token used to renew an expired access token. */
  readonly refreshToken?: string;
}

/**
 * Read-only HTTP or WebSocket handshake authentication headers returned by an auth provider.
 */
export type AuthHeaders = Readonly<Record<string, string>>;

/**
 * Authentication provider boundary contract for Phase 3 API, WebSocket, and fixture layers.
 *
 * Implementations encapsulate token acquisition, caching, refresh behavior, and header formatting.
 */
export interface IAuthProvider {
  /**
   * Returns an active authentication token, reusing a cached token when valid.
   *
   * @param forceRefresh - When `true`, bypasses cached token state and requests a fresh token.
   * @returns Promise resolving to the raw token string.
   */
  getToken(forceRefresh?: boolean): Promise<string>;

  /**
   * Builds read-only authentication headers suitable for API or WebSocket requests.
   *
   * @param forceRefresh - When `true`, forces token renewal before constructing headers.
   * @returns Promise resolving to a read-only map of header names to header values.
   */
  getAuthHeaders(forceRefresh?: boolean): Promise<AuthHeaders>;

  /**
   * Optionally clears cached token state so the next auth request forces re-authentication.
   */
  invalidateToken?(): void;
}
