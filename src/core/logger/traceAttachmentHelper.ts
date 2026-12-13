import type { Page, TestInfo } from '@playwright/test';
import {
  attachErrorClassification,
  type ErrorClassificationResult,
  type ErrorContext,
} from '@core/errors';
import { sanitizeRecord, sanitizeUrl } from '@utils/sanitization';
import { safeJsonStringify } from '@utils/helpers';
import type { ILogger } from './logger.types';
import { formatLogEntriesAsText } from './structuredLogger';

const DEFAULT_LOGS_JSON_ATTACHMENT_NAME = 'execution-logs.json' as const;
const DEFAULT_LOGS_TEXT_ATTACHMENT_NAME = 'execution-logs.txt' as const;
const DEFAULT_SCREENSHOT_ATTACHMENT_NAME = 'failure-screenshot.png' as const;
const DEFAULT_SCREENSHOT_TIMEOUT_MS = 5_000;
const TRACE_ATTACHMENT_NAME = 'trace' as const;

const PAGE_CLOSED_ERROR_PATTERN =
  /Target page, context or browser has been closed|Target closed|Session closed|Page closed/i;

/**
 * Options configuring how buffered logger entries are attached to Playwright test results.
 */
export interface AttachLogsOptions {
  /** Attachment name for sanitized JSON logs (defaults to `'execution-logs.json'`). */
  readonly attachmentName?: string;
  /** Whether to also attach a plain-text log file (defaults to `true`, `'execution-logs.txt'`). */
  readonly includePlainText?: boolean;
  /** Whether to attach log files when the logger buffer is empty (defaults to `false`). */
  readonly attachIfEmpty?: boolean;
}

/**
 * Options configuring failure artifact collection in {@link attachFailureArtifacts}.
 */
export interface FailureArtifactOptions {
  /** Optional Playwright page associated with the test failure. */
  readonly page?: Page | undefined;
  /** Optional error or thrown value to classify and attach as a structured report. */
  readonly error?: unknown;
  /** Optional structured logger whose buffered entries will be attached on failure. */
  readonly logger?: ILogger | undefined;
  /** Attachment name for the captured failure screenshot (defaults to `'failure-screenshot.png'`). */
  readonly screenshotName?: string;
  /** Whether to capture a full-page screenshot (defaults to `true`). */
  readonly fullPageScreenshot?: boolean;
  /** Timeout in milliseconds for screenshot capture (defaults to `5000`). */
  readonly screenshotTimeoutMs?: number;
  /** Additional contextual metadata merged into the attached error classification payload. */
  readonly reproductionContext?: ErrorContext;
  /** Ordered human-readable steps to reproduce the failure. */
  readonly reproductionSteps?: readonly string[];
}

/**
 * Outcome status of capturing and attaching a diagnostic page screenshot.
 */
export type ScreenshotStatus =
  | 'attached'
  | 'skipped_no_page'
  | 'skipped_page_closed'
  | 'failed';

/**
 * Summary of diagnostic artifacts collected and attached after a test failure.
 */
export interface FailureArtifactsSummary {
  /** Whether log attachments were successfully added to the test report. */
  readonly logsAttached: boolean;
  /** Final outcome of page screenshot capture and attachment. */
  readonly screenshotStatus: ScreenshotStatus;
  /** Error classification summary when `options.error` was provided and classified. */
  readonly classification?: ErrorClassificationResult;
  /** Sanitized URL of the page when diagnostics were captured, if available. */
  readonly pageUrl?: string;
  /** Whether Playwright already recorded a `'trace'` attachment on `testInfo.attachments`. */
  readonly hasExistingTraceAttachment: boolean;
}

/**
 * Safely extracts a readable reason string from an unknown thrown value without throwing.
 */
function safeErrorReason(error: unknown): string {
  if (error instanceof Error) {
    try {
      const message = error.message;
      return typeof message === 'string' ? message : String(message);
    } catch {
      return '[Unreadable error message]';
    }
  }

  try {
    return String(error);
  } catch {
    return '[Unstringifiable error]';
  }
}

/**
 * Best-effort warning logger that suppresses any internal logging errors during teardown.
 */
function safeLogWarn(
  logger: ILogger | undefined,
  message: string,
  error?: unknown
): void {
  if (logger === undefined) {
    return;
  }

  try {
    if (error !== undefined) {
      logger.warn(message, {
        metadata: { reason: safeErrorReason(error) },
      });
    } else {
      logger.warn(message);
    }
  } catch {
    // Suppress logging errors so diagnostics never crash test teardown.
  }
}

/**
 * Resolves JSON and plain-text attachment filenames from caller options.
 */
function resolveLogAttachmentNames(attachmentName?: string): {
  readonly jsonName: string;
  readonly textName: string;
} {
  const trimmed = attachmentName?.trim();
  if (trimmed === undefined || trimmed === '') {
    return {
      jsonName: DEFAULT_LOGS_JSON_ATTACHMENT_NAME,
      textName: DEFAULT_LOGS_TEXT_ATTACHMENT_NAME,
    };
  }

  const textName = /\.json$/i.test(trimmed)
    ? trimmed.replace(/\.json$/i, '.txt')
    : `${trimmed}.txt`;

  return {
    jsonName: trimmed,
    textName,
  };
}

/**
 * Resolves a positive or zero screenshot timeout, falling back to `5000`ms for invalid inputs.
 */
function resolveScreenshotTimeoutMs(timeoutMs?: number): number {
  if (
    timeoutMs !== undefined &&
    Number.isFinite(timeoutMs) &&
    timeoutMs >= 0
  ) {
    return timeoutMs;
  }

  return DEFAULT_SCREENSHOT_TIMEOUT_MS;
}

/**
 * Resolves a non-empty attachment filename, falling back to the provided default.
 */
function resolveAttachmentName(
  candidate: string | undefined,
  fallback: string
): string {
  const trimmed = candidate?.trim();
  return trimmed !== undefined && trimmed !== '' ? trimmed : fallback;
}

/**
 * Checks whether a page became closed either according to `page.isClosed()` or the thrown error message.
 */
function isPageClosedMidFlight(page: Page, error: unknown): boolean {
  try {
    if (page.isClosed()) {
      return true;
    }
  } catch {
    // Fall back to error message matching if page.isClosed() throws.
  }

  return PAGE_CLOSED_ERROR_PATTERN.test(safeErrorReason(error));
}

/**
 * Attaches buffered structured logger records to a Playwright test report as sanitized JSON
 * (`application/json`) and optional formatted plain text (`text/plain`).
 *
 * Attachment and serialization failures are caught, logged as warnings, and swallowed so
 * test teardown is never crashed.
 *
 * @param testInfo - Playwright test info (or structural subset providing `attach`).
 * @param logger - Logger instance holding buffered execution entries.
 * @param options - Optional attachment naming, plain-text toggle, and empty-buffer behavior.
 * @returns `true` if log artifacts were attached, or `false` if skipped due to empty logs or error.
 */
export async function attachLogsToTest(
  testInfo: Pick<TestInfo, 'attach'>,
  logger: ILogger,
  options?: AttachLogsOptions
): Promise<boolean> {
  const { jsonName, textName } = resolveLogAttachmentNames(
    options?.attachmentName
  );
  const includePlainText = options?.includePlainText ?? true;
  const attachIfEmpty = options?.attachIfEmpty ?? false;

  try {
    const entries = logger.getEntries();
    if (entries.length === 0 && !attachIfEmpty) {
      return false;
    }

    await testInfo.attach(jsonName, {
      body: safeJsonStringify(entries, 2),
      contentType: 'application/json',
    });

    if (includePlainText) {
      await testInfo.attach(textName, {
        body: formatLogEntriesAsText(entries),
        contentType: 'text/plain',
      });
    }

    return true;
  } catch (error: unknown) {
    safeLogWarn(logger, 'Failed to attach execution logs to test report.', error);
    return false;
  }
}

/**
 * Safely captures diagnostic metadata (sanitized URL, best-effort page title, and screenshot buffer)
 * from a Playwright {@link Page} without throwing if the page is missing, closed, or times out.
 *
 * @param page - Playwright page instance, or `undefined` for non-UI tests.
 * @param options - Optional full-page capture toggle, screenshot timeout, and logger for warnings.
 * @returns Diagnostic capture outcome including status, optional screenshot buffer, URL, and title.
 */
export async function capturePageDiagnostics(
  page: Page | undefined,
  options?: {
    readonly fullPage?: boolean;
    readonly timeoutMs?: number;
    readonly logger?: ILogger;
  }
): Promise<{
  readonly status: ScreenshotStatus;
  readonly screenshot?: Buffer;
  readonly pageUrl?: string;
  readonly pageTitle?: string;
}> {
  if (page === undefined || page === null) {
    return { status: 'skipped_no_page' };
  }

  try {
    if (page.isClosed()) {
      return { status: 'skipped_page_closed' };
    }
  } catch (error: unknown) {
    safeLogWarn(
      options?.logger,
      'Failed to inspect page closed state during diagnostics capture.',
      error
    );
    return { status: 'failed' };
  }

  let pageUrl: string | undefined;
  try {
    const rawUrl = page.url();
    if (typeof rawUrl === 'string' && rawUrl !== '') {
      pageUrl = sanitizeUrl(rawUrl);
    }
  } catch {
    // Best-effort URL capture; proceed to remaining diagnostics.
  }

  let pageTitle: string | undefined;
  try {
    const rawTitle = await page.title();
    if (typeof rawTitle === 'string' && rawTitle.trim() !== '') {
      pageTitle = rawTitle;
    }
  } catch {
    // Best-effort title capture; page may be navigating or closing.
  }

  try {
    if (page.isClosed()) {
      return {
        status: 'skipped_page_closed',
        ...(pageUrl !== undefined ? { pageUrl } : {}),
      };
    }

    const fullPage = options?.fullPage ?? true;
    const timeout = resolveScreenshotTimeoutMs(options?.timeoutMs);
    const screenshot = await page.screenshot({ fullPage, timeout });

    return {
      status: 'attached',
      screenshot,
      ...(pageUrl !== undefined ? { pageUrl } : {}),
      ...(pageTitle !== undefined ? { pageTitle } : {}),
    };
  } catch (error: unknown) {
    safeLogWarn(
      options?.logger,
      'Failed to capture page screenshot during failure diagnostics.',
      error
    );

    if (isPageClosedMidFlight(page, error)) {
      return {
        status: 'skipped_page_closed',
        ...(pageUrl !== undefined ? { pageUrl } : {}),
      };
    }

    return {
      status: 'failed',
      ...(pageUrl !== undefined ? { pageUrl } : {}),
    };
  }
}

/**
 * Collects and attaches failure diagnostics to a Playwright {@link TestInfo}, including
 * page screenshot capture, existing Playwright trace detection, error classification reporting,
 * and structured execution logs.
 *
 * Never calls `context.tracing.stop()`, allowing Playwright's native tracing configuration to
 * manage trace lifecycle cleanly, and never throws during teardown.
 *
 * @param testInfo - Playwright test info (or structural subset with `annotations`, `attachments`, and `attach`).
 * @param options - Optional page, error, logger, screenshot settings, and reproduction metadata.
 * @returns Summary describing attached artifacts, screenshot status, error classification, and trace presence.
 */
export async function attachFailureArtifacts(
  testInfo: Pick<TestInfo, 'annotations' | 'attachments' | 'attach'>,
  options?: FailureArtifactOptions
): Promise<FailureArtifactsSummary> {
  const screenshotName = resolveAttachmentName(
    options?.screenshotName,
    DEFAULT_SCREENSHOT_ATTACHMENT_NAME
  );

  const diagnostics = await capturePageDiagnostics(options?.page, {
    ...(options?.fullPageScreenshot !== undefined
      ? { fullPage: options.fullPageScreenshot }
      : {}),
    ...(options?.screenshotTimeoutMs !== undefined
      ? { timeoutMs: options.screenshotTimeoutMs }
      : {}),
    ...(options?.logger !== undefined ? { logger: options.logger } : {}),
  });

  let screenshotStatus: ScreenshotStatus = diagnostics.status;
  if (diagnostics.screenshot !== undefined) {
    try {
      await testInfo.attach(screenshotName, {
        body: diagnostics.screenshot,
        contentType: 'image/png',
      });
      screenshotStatus = 'attached';
    } catch (error: unknown) {
      screenshotStatus = 'failed';
      safeLogWarn(
        options?.logger,
        `Failed to attach failure screenshot "${screenshotName}" to test report.`,
        error
      );
    }
  }

  let hasExistingTraceAttachment = false;
  try {
    hasExistingTraceAttachment =
      Array.isArray(testInfo.attachments) &&
      testInfo.attachments.some(
        (attachment) => attachment?.name === TRACE_ATTACHMENT_NAME
      );
  } catch {
    hasExistingTraceAttachment = false;
  }

  const pageUrl = diagnostics.pageUrl;
  const pageTitle = diagnostics.pageTitle;

  let classification: ErrorClassificationResult | undefined;
  if (options?.error !== undefined) {
    try {
      classification = await attachErrorClassification(options.error, testInfo, {
        extraContext: {
          ...sanitizeRecord(options.reproductionContext),
          ...(pageUrl ? { pageUrl } : {}),
          ...(pageTitle ? { pageTitle } : {}),
        },
        ...(options.reproductionSteps !== undefined
          ? { reproductionSteps: options.reproductionSteps }
          : {}),
      });
    } catch (error: unknown) {
      safeLogWarn(
        options?.logger,
        'Failed to classify and attach error details during failure artifact collection.',
        error
      );
    }
  }

  const logsAttached =
    options?.logger !== undefined
      ? await attachLogsToTest(testInfo, options.logger)
      : false;

  return {
    logsAttached,
    screenshotStatus,
    ...(classification !== undefined ? { classification } : {}),
    ...(pageUrl !== undefined ? { pageUrl } : {}),
    hasExistingTraceAttachment,
  };
}
