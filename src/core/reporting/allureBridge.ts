import { test, type TestInfo } from '@playwright/test';
import { label, tag } from 'allure-js-commons';
import type { ErrorClassificationResult } from '../errors/errorClassifier';
import type { AllureErrorMetadataOptions } from './reporting.types';

const emittedTestInfos = new WeakSet<object>();

/**
 * Checks whether the supplied value is the active Playwright {@link TestInfo}
 * instance for the currently executing test.
 *
 * Returns `false` when called outside a live Playwright test runner (where
 * `test.info()` throws) or when passed a mock/stale `TestInfo` object.
 *
 * @param testInfo - Candidate `TestInfo` value to verify.
 * @returns `true` if `testInfo` matches `test.info()` for the active test.
 */
export function isLivePlaywrightTestInfo(testInfo: unknown): boolean {
  if (testInfo === null || typeof testInfo !== 'object') {
    return false;
  }

  try {
    return test.info() === testInfo;
  } catch {
    return false;
  }
}

/**
 * Emits Allure classification labels and tags (`error_category`, `error_code`,
 * and category tag) for a classified test failure.
 *
 * Emission is idempotent per live `testInfo` instance and safely no-ops when
 * disabled, when given a non-live `TestInfo` mock, or if Allure emission fails.
 *
 * @param testInfo - Playwright `TestInfo` handle for the active test.
 * @param classification - Normalized error classification outcome.
 * @param options - Optional bridge configuration controlling emission.
 * @returns Promise that resolves once Allure metadata emission completes or safely no-ops.
 */
export async function emitAllureErrorMetadata(
  testInfo: Pick<TestInfo, 'annotations' | 'attach'>,
  classification: ErrorClassificationResult,
  options?: AllureErrorMetadataOptions
): Promise<void> {
  if (options?.enabled === false || !isLivePlaywrightTestInfo(testInfo)) {
    return;
  }

  if (emittedTestInfos.has(testInfo)) {
    return;
  }

  emittedTestInfos.add(testInfo);

  try {
    await label('error_category', classification.categoryLabel);
    await label('error_code', classification.code);
    await tag(classification.categoryLabel);
  } catch {
    // Never mask or throw over the original test failure if Allure reporting fails.
  }
}
