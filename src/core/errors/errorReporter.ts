import type { TestInfo } from '@playwright/test';
import { emitAllureErrorMetadata } from '@core/reporting';
import { maskStringSecrets, sanitizeRecord } from '@utils/sanitization';
import { safeJsonStringify } from '@utils/helpers';
import type { ErrorContext } from './error.types';
import {
  getErrorClassification,
  type ClassifyErrorOptions,
  type ErrorClassificationResult,
} from './errorClassifier';

const DEFAULT_ATTACHMENT_NAME = 'error-classification.json' as const;
const ERROR_CATEGORY_ANNOTATION_TYPE = 'error_category' as const;
const ERROR_CODE_ANNOTATION_TYPE = 'error_code' as const;

/**
 * Options controlling error classification enrichment, payload metadata, and Playwright
 * test attachment naming in {@link attachErrorClassification} and {@link buildErrorReportPayload}.
 */
export interface AttachErrorClassificationOptions extends ClassifyErrorOptions {
  /** Attachment name passed to `testInfo.attach` (defaults to `'error-classification.json'`). */
  readonly attachmentName?: string;
  /** Additional sanitized report-level metadata attached alongside the serialized error. */
  readonly extraContext?: ErrorContext;
}

/**
 * Builds a clean, sanitized, JSON-ready report payload from an {@link ErrorClassificationResult}
 * and optional reporting metadata without mutating `classification.error`.
 *
 * @param classification - Normalized classification output returned by {@link getErrorClassification}.
 * @param options - Optional extra context and reproduction steps to include in the report payload.
 * @returns Sanitized plain record suitable for JSON serialization and test attachments.
 */
export function buildErrorReportPayload(
  classification: ErrorClassificationResult,
  options?: AttachErrorClassificationOptions
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    category: classification.category,
    categoryLabel: classification.categoryLabel,
    code: classification.code,
    serialized: classification.serialized,
  };

  if (options?.extraContext !== undefined) {
    payload.extraContext = sanitizeRecord(options.extraContext);
  }

  if (options?.reproductionSteps !== undefined) {
    payload.reproductionSteps = options.reproductionSteps.map((step) =>
      maskStringSecrets(typeof step === 'string' ? step : String(step))
    );
  }

  return payload;
}

/**
 * Appends `error_category` and `error_code` annotations to Playwright `testInfo.annotations`,
 * deduplicating any annotation whose `(type, description)` pair is already present.
 *
 * @param testInfo - Playwright test info (or structural subset containing `annotations`).
 * @param classification - Normalized error classification result to record as annotations.
 */
export function tagTestWithError(
  testInfo: Pick<TestInfo, 'annotations'>,
  classification: ErrorClassificationResult
): void {
  if (!Array.isArray(testInfo?.annotations)) {
    return;
  }

  const annotationsToAdd: ReadonlyArray<{
    readonly type: string;
    readonly description: string;
  }> = [
    {
      type: ERROR_CATEGORY_ANNOTATION_TYPE,
      description: classification.categoryLabel,
    },
    {
      type: ERROR_CODE_ANNOTATION_TYPE,
      description: classification.code,
    },
  ];

  for (const annotation of annotationsToAdd) {
    const alreadyExists = testInfo.annotations.some(
      (existing) =>
        existing.type === annotation.type &&
        existing.description === annotation.description
    );
    if (!alreadyExists) {
      testInfo.annotations.push({
        type: annotation.type,
        description: annotation.description,
      });
    }
  }
}

/**
 * Classifies an unknown error, tags Playwright {@link TestInfo} annotations with the resolved
 * error category and code, attaches a sanitized JSON report to the test output, and optionally
 * forwards classification metadata to Allure via {@link emitAllureErrorMetadata} when running
 * against a live Playwright test context.
 *
 * Annotation, attachment, and Allure metadata bridging failures are caught and suppressed so
 * reporting errors never mask or throw over the original test failure.
 *
 * @param error - Caught error or arbitrary thrown value.
 * @param testInfo - Playwright test info (or structural subset supporting `annotations` and `attach`).
 * @param options - Optional classification metadata, extra report context, and attachment name.
 * @returns Promise resolving to the {@link ErrorClassificationResult}.
 */
export async function attachErrorClassification(
  error: unknown,
  testInfo: Pick<TestInfo, 'annotations' | 'attach'>,
  options?: AttachErrorClassificationOptions
): Promise<ErrorClassificationResult> {
  const classifyOptions: ClassifyErrorOptions = {
    context: options?.context,
    reproductionSteps: options?.reproductionSteps,
    details: options?.details,
  };
  const classification = getErrorClassification(error, classifyOptions);

  try {
    tagTestWithError(testInfo, classification);
  } catch {
    // Suppress annotation errors so reporting never masks the original test failure.
  }

  try {
    const rawAttachmentName = options?.attachmentName;
    const attachmentName =
      rawAttachmentName !== undefined && rawAttachmentName.trim() !== ''
        ? rawAttachmentName
        : DEFAULT_ATTACHMENT_NAME;
    const payload = buildErrorReportPayload(classification, options);

    await testInfo.attach(attachmentName, {
      body: safeJsonStringify(payload, 2),
      contentType: 'application/json',
    });
  } catch {
    // Suppress attachment errors so reporting never masks the original test failure.
  }

  try {
    await emitAllureErrorMetadata(testInfo, classification);
  } catch {
    // Suppress Allure metadata bridging errors so reporting never masks the original test failure.
  }

  return classification;
}
