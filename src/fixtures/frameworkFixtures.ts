import {
  test as base,
  expect,
  request as playwrightRequest,
  type TestInfo,
} from '@playwright/test';
import { getConfig } from '@config/index';
import { createApiClient } from '@core/api';
import { isFrameworkError } from '@core/errors';
import {
  attachFailureArtifacts,
  attachLogsToTest,
  createLogger,
  type ILogger,
} from '@core/logger';
import { createUIActions } from '@core/ui';
import {
  createWebSocketClient,
  type WebSocketClient,
  type WebSocketClientOptions,
} from '@core/websockets';
import {
  ApiAuthProvider,
  isPlainObject,
  safeJsonStringify,
} from '@utils/index';
import { CleanupRegistry } from './cleanupRegistry';
import type {
  FrameworkTestFixtures,
  FrameworkTestOptions,
  FrameworkWorkerFixtures,
  WebSocketFactory,
} from './fixture.types';

const ERROR_CATEGORY_ANNOTATION_TYPE = 'error_category' as const;
const ERROR_CLASSIFICATION_ATTACHMENT_NAME = 'error-classification.json' as const;
const FAILURE_SCREENSHOT_ATTACHMENT_NAME = 'failure-screenshot.png' as const;
const EXECUTION_LOGS_ATTACHMENT_NAME = 'execution-logs.json' as const;
const CLEANUP_ERRORS_ATTACHMENT_NAME = 'cleanup-errors.json' as const;
const UNKNOWN_TEST_ERROR_MESSAGE = 'Test failed with unknown error.' as const;

/**
 * Internal auto-fixture contract managing per-test failure observability and log attachment.
 */
interface InternalFrameworkFixtures {
  readonly _failureObservability: void;
}

/**
 * Snapshot of failure diagnostic artifacts and annotations already attached to a test result.
 */
export interface AttachmentState {
  /** Whether an error classification annotation or JSON report has already been recorded. */
  readonly hasClassification: boolean;
  /** Whether a failure screenshot attachment has already been recorded. */
  readonly hasScreenshot: boolean;
  /** Whether structured execution logs (`execution-logs.json`) have already been recorded. */
  readonly hasLogs: boolean;
}

/**
 * Emits a best-effort warning log while suppressing any logger failures during fixture teardown.
 */
function safeTeardownWarn(
  logger: ILogger,
  message: string,
  error: unknown
): void {
  try {
    logger.warn(message, {
      metadata: {
        reason: error instanceof Error ? error.message : String(error),
      },
    });
  } catch {
    // Suppress teardown logging failures so primary test results are never masked.
  }
}

/**
 * Determines whether a Playwright test failed, timed out, was interrupted, or threw any error.
 *
 * @param testInfo - Playwright test info (or structural subset containing failure fields).
 * @returns `true` if the test recorded an error or deviated from its `expectedStatus`.
 */
export function hasTestFailed(
  testInfo: Pick<TestInfo, 'error' | 'errors' | 'status' | 'expectedStatus'>
): boolean {
  return (
    testInfo.error !== undefined ||
    testInfo.errors.length > 0 ||
    (testInfo.status !== undefined &&
      testInfo.status !== testInfo.expectedStatus)
  );
}

/**
 * Normalizes a Playwright `TestInfoError` plain object or unknown thrown value into an
 * `Error` or {@link FrameworkError} instance suitable for {@link classifyError}.
 *
 * Reconstructs an `Error` instance from plain `TestInfoError` records (preserving `message`
 * or `value`, `stack`, and optional string `name`) so assertion patterns and `TimeoutError`
 * names classify accurately instead of degrading to `[object Object]`.
 *
 * @param rawError - Raw `testInfo.error`, `testInfo.errors[0]`, or arbitrary thrown value.
 * @returns Normalized error value, or `undefined` when `rawError` is `undefined` or `null`.
 */
export function normalizeTestError(rawError: unknown): unknown {
  if (rawError === undefined || rawError === null) {
    return undefined;
  }

  if (isFrameworkError(rawError) || rawError instanceof Error) {
    return rawError;
  }

  if (isPlainObject(rawError)) {
    const message =
      typeof rawError.message === 'string' && rawError.message.trim() !== ''
        ? rawError.message
        : typeof rawError.value === 'string' && rawError.value.trim() !== ''
          ? rawError.value
          : UNKNOWN_TEST_ERROR_MESSAGE;

    const reconstructed = new Error(message);
    if (typeof rawError.name === 'string' && rawError.name.trim() !== '') {
      reconstructed.name = rawError.name;
    }
    if (typeof rawError.stack === 'string') {
      reconstructed.stack = rawError.stack;
    }
    return reconstructed;
  }

  return rawError;
}

/**
 * Inspects Playwright `annotations` and `attachments` to identify which failure diagnostics
 * have already been attached during action execution or earlier teardown steps.
 *
 * @param testInfo - Playwright test info (or structural subset containing `annotations` and `attachments`).
 * @returns {@link AttachmentState} flags preventing duplicate screenshot, classification, and log attachments.
 */
export function getAttachmentState(
  testInfo: Pick<TestInfo, 'annotations' | 'attachments'>
): AttachmentState {
  const annotations = Array.isArray(testInfo.annotations)
    ? testInfo.annotations
    : [];
  const attachments = Array.isArray(testInfo.attachments)
    ? testInfo.attachments
    : [];

  const hasClassification =
    annotations.some(
      (annotation) => annotation?.type === ERROR_CATEGORY_ANNOTATION_TYPE
    ) ||
    attachments.some(
      (attachment) =>
        attachment?.name === ERROR_CLASSIFICATION_ATTACHMENT_NAME
    );

  const hasScreenshot = attachments.some(
    (attachment) => attachment?.name === FAILURE_SCREENSHOT_ATTACHMENT_NAME
  );

  const hasLogs = attachments.some(
    (attachment) => attachment?.name === EXECUTION_LOGS_ATTACHMENT_NAME
  );

  return {
    hasClassification,
    hasScreenshot,
    hasLogs,
  };
}

/**
 * Extended Playwright `test` instance wired with worker-scoped configuration, structured logging,
 * automatic failure observability, LIFO cleanup registry, lazy authentication, and UI/API/WS clients.
 */
export const test = base.extend<
  FrameworkTestFixtures & FrameworkTestOptions & InternalFrameworkFixtures,
  FrameworkWorkerFixtures
>({
  authProviderOption: [undefined, { option: true }],
  authCredentials: [undefined, { option: true }],
  authTokenEndpoint: [undefined, { option: true }],
  apiBaseUrlOverride: [undefined, { option: true }],
  wsBaseUrlOverride: [undefined, { option: true }],

  runtimeConfig: [
    async ({}, use) => {
      await use(getConfig());
    },
    { scope: 'worker' },
  ],

  logger: async ({ runtimeConfig }, use, testInfo) => {
    const logger = createLogger({
      level: runtimeConfig.logLevel,
      scope: 'TEST',
      testContext: {
        testId: testInfo.testId,
        workerIndex: testInfo.workerIndex,
      },
    });

    await use(logger);
  },

  _failureObservability: [
    async ({ logger }, use, testInfo) => {
      try {
        await use();
      } finally {
        try {
          if (hasTestFailed(testInfo)) {
            const { hasClassification, hasLogs } = getAttachmentState(testInfo);

            if (!hasClassification) {
              await attachFailureArtifacts(testInfo, {
                error: normalizeTestError(
                  testInfo.error ?? testInfo.errors[0]
                ),
                logger: hasLogs ? undefined : logger,
              });
            } else if (!hasLogs) {
              await attachLogsToTest(testInfo, logger);
            }
          }
        } catch (error: unknown) {
          safeTeardownWarn(
            logger,
            'Failed to collect failure observability artifacts during teardown.',
            error
          );
        }
      }
    },
    { auto: true },
  ],

  cleanup: async ({ logger, _failureObservability }, use, testInfo) => {
    void _failureObservability;
    const registry = new CleanupRegistry(logger);

    try {
      await use(registry);
    } finally {
      const summary = await registry.runAll();
      if (summary.failedCount > 0) {
        try {
          await testInfo.attach(CLEANUP_ERRORS_ATTACHMENT_NAME, {
            body: safeJsonStringify(summary.errors, 2),
            contentType: 'application/json',
          });
        } catch (error: unknown) {
          safeTeardownWarn(
            logger,
            'Failed to attach cleanup errors to test report.',
            error
          );
        }
      }
    }
  },

  page: async ({ page, logger, _failureObservability }, use, testInfo) => {
    void logger;
    void _failureObservability;

    try {
      await use(page);
    } finally {
      try {
        if (hasTestFailed(testInfo)) {
          const { hasClassification, hasScreenshot } =
            getAttachmentState(testInfo);

          if (!hasScreenshot || !hasClassification) {
            await attachFailureArtifacts(testInfo, {
              page: hasScreenshot ? undefined : page,
              error: hasClassification
                ? undefined
                : normalizeTestError(testInfo.error ?? testInfo.errors[0]),
              logger: undefined,
            });
          }
        }
      } catch (error: unknown) {
        safeTeardownWarn(
          logger,
          'Failed to capture page failure diagnostics during teardown.',
          error
        );
      }
    }
  },

  authProvider: async (
    {
      authProviderOption,
      authCredentials,
      authTokenEndpoint,
      apiBaseUrlOverride,
      runtimeConfig,
      logger,
    },
    use
  ) => {
    if (authProviderOption !== undefined) {
      await use(authProviderOption);
      return;
    }

    const trimmedEndpoint = authTokenEndpoint?.trim();
    if (
      trimmedEndpoint !== undefined &&
      trimmedEndpoint !== '' &&
      authCredentials !== undefined
    ) {
      const resolvedBaseUrl =
        apiBaseUrlOverride?.trim() || runtimeConfig.apiBaseUrl;
      const requestContext = await playwrightRequest.newContext({
        baseURL: resolvedBaseUrl,
      });

      try {
        const provider = new ApiAuthProvider({
          requestContext,
          baseUrl: resolvedBaseUrl,
          tokenEndpoint: trimmedEndpoint,
          credentials: authCredentials,
          logger,
        });
        await use(provider);
      } finally {
        await requestContext.dispose().catch((error: unknown) => {
          safeTeardownWarn(
            logger.child('AUTH'),
            'Failed to dispose auth provider request context during teardown.',
            error
          );
        });
      }
      return;
    }

    await use(undefined);
  },

  ui: async ({ page, runtimeConfig, logger }, use, testInfo) => {
    const ui = createUIActions({
      page,
      logger,
      testInfo,
      config: runtimeConfig,
    });

    await use(ui);
  },

  api: async (
    { request, runtimeConfig, logger, authProvider, apiBaseUrlOverride },
    use,
    testInfo
  ) => {
    const trimmedBaseUrl = apiBaseUrlOverride?.trim();
    const client = createApiClient({
      requestContext: request,
      logger,
      config: runtimeConfig,
      ...(trimmedBaseUrl !== undefined && trimmedBaseUrl !== ''
        ? { baseUrl: trimmedBaseUrl }
        : {}),
      ...(authProvider !== undefined ? { authProvider } : {}),
      testInfo,
    });

    await use(client);
  },

  createWs: async (
    { runtimeConfig, logger, authProvider, wsBaseUrlOverride },
    use,
    testInfo
  ) => {
    const createdClients: WebSocketClient[] = [];
    const wsLogger = logger.child('WS');
    const trimmedWsOverride = wsBaseUrlOverride?.trim();

    const factory: WebSocketFactory = (overrides) => {
      const resolvedBaseUrl =
        overrides?.baseUrl !== undefined
          ? overrides.baseUrl
          : trimmedWsOverride !== undefined && trimmedWsOverride !== ''
            ? trimmedWsOverride
            : undefined;
      const resolvedAuthProvider =
        overrides !== undefined && 'authProvider' in overrides
          ? overrides.authProvider
          : authProvider;

      const clientOptions: WebSocketClientOptions = {
        ...overrides,
        logger,
        config: runtimeConfig,
        testInfo,
        ...(resolvedBaseUrl !== undefined ? { baseUrl: resolvedBaseUrl } : {}),
        ...(resolvedAuthProvider !== undefined
          ? { authProvider: resolvedAuthProvider }
          : {}),
      };

      const client = createWebSocketClient(clientOptions);
      createdClients.push(client);
      return client;
    };

    try {
      await use(factory);
    } finally {
      for (const client of createdClients
        .splice(0, createdClients.length)
        .reverse()) {
        try {
          await client.close();
        } catch (error: unknown) {
          safeTeardownWarn(
            wsLogger,
            'Failed to close WebSocket client during teardown.',
            error
          );
        }
      }
    }
  },

  ws: async ({ createWs }, use) => {
    await use(createWs());
  },
});

/**
 * Re-exported Playwright `expect` assertion library paired with the framework {@link test} runner.
 */
export { expect };
