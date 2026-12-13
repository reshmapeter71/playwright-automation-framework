import type { ILogger } from '@core/logger';
import type { ApiClient } from '@core/api';
import type { UIActions } from '@core/ui';
import type { WebSocketClient, WebSocketClientOptions } from '@core/websockets';
import type { RuntimeConfig } from '@config/index';
import type { AuthCredentials, IAuthProvider } from '@utils/index';
import type { ICleanupRegistry } from './cleanupRegistry';

/**
 * Factory function creating an isolated {@link WebSocketClient} instance bound to the current test's
 * logger, runtime configuration, and `TestInfo`, with automatic teardown registration.
 *
 * @param overrides - Optional {@link WebSocketClientOptions} overrides excluding framework-managed `logger`, `config`, and `testInfo`.
 * @returns Newly created {@link WebSocketClient} instance registered for teardown cleanup.
 */
export type WebSocketFactory = (
  overrides?: Partial<Omit<WebSocketClientOptions, 'logger' | 'config' | 'testInfo'>>
) => WebSocketClient;

/**
 * Worker-scoped Playwright fixtures shared across all tests running on the same worker process.
 */
export interface FrameworkWorkerFixtures {
  /** Validated, frozen runtime configuration snapshot resolved for the active test worker. */
  readonly runtimeConfig: RuntimeConfig;
}

/**
 * Configurable Playwright test options accepted via `test.use(...)` to customize auth and service endpoints.
 */
export interface FrameworkTestOptions {
  /** Pre-configured IAuthProvider instance injected via `test.use(...)`. */
  authProviderOption: IAuthProvider | undefined;
  /** Credentials used to auto-create `ApiAuthProvider` when `authTokenEndpoint` is set. */
  authCredentials: AuthCredentials | undefined;
  /** Token endpoint used with `authCredentials` when `authProviderOption` is omitted. */
  authTokenEndpoint: string | undefined;
  /** Optional API base URL override for a test file or `test.describe` block. */
  apiBaseUrlOverride: string | undefined;
  /** Optional WebSocket base URL override for a test file or `test.describe` block. */
  wsBaseUrlOverride: string | undefined;
}

/**
 * Test-scoped Playwright fixtures injected into each test case by the framework fixture graph.
 */
export interface FrameworkTestFixtures {
  /** Test-scoped structured logger bound to the current Playwright `TestInfo` context. */
  readonly logger: ILogger;
  /** Per-test LIFO cleanup registry executed during teardown regardless of test outcome. */
  readonly cleanup: ICleanupRegistry;
  /** Resolved authentication provider instance for API and WebSocket clients, or `undefined` when unconfigured. */
  readonly authProvider: IAuthProvider | undefined;
  /** Structured UI action wrapper bound to the current Playwright `Page`, logger, and runtime config. */
  readonly ui: UIActions;
  /** Observable API client bound to the test's request context, logger, config, and resolved auth provider. */
  readonly api: ApiClient;
  /** Primary managed WebSocket client pre-bound to the test's logger, config, auth provider, and cleanup registry. */
  readonly ws: WebSocketClient;
  /** Factory creating additional managed {@link WebSocketClient} instances registered for automatic teardown. */
  readonly createWs: WebSocketFactory;
}
