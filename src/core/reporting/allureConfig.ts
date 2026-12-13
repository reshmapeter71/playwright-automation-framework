import { Status } from 'allure-js-commons';
import os from 'node:os';
import { REPORT_CATEGORY_LABELS } from '../errors/error.types';
import { sanitizeUrl } from '../../utils/sanitization';
import {
  isCIEnvironment,
  parseUrl,
  resolveWorkerCount,
} from '../../config/envPrimitives';
import type {
  AllureCategoryRule,
  AllureEnvironmentInfo,
} from './reporting.types';

/**
 * Default output directory for raw Allure test result files.
 */
export const ALLURE_RESULTS_DIR = 'allure-results' as const;

/**
 * Builds the ordered Allure failure category classification rules.
 *
 * Rules are evaluated top-to-bottom by Allure: explicit framework error classes
 * (`FeatureBugError`, `ScriptError`) take precedence via stack-trace matching,
 * followed by assertion vs. Playwright infrastructure message patterns, and
 * finally status-based fallbacks (`failed` -> Feature Bug, `broken` -> Script Error).
 *
 * @returns Fresh array of ordered {@link AllureCategoryRule} definitions.
 */
export function getAllureCategories(): AllureCategoryRule[] {
  return [
    {
      name: REPORT_CATEGORY_LABELS.FEATURE_BUG,
      matchedStatuses: [Status.FAILED, Status.BROKEN],
      traceRegex: '(?s).*\\bFeatureBugError\\b.*',
    },
    {
      name: REPORT_CATEGORY_LABELS.SCRIPT_ERROR,
      matchedStatuses: [Status.FAILED, Status.BROKEN],
      traceRegex: '(?s).*\\bScriptError\\b.*',
    },
    {
      name: REPORT_CATEGORY_LABELS.FEATURE_BUG,
      matchedStatuses: [Status.FAILED, Status.BROKEN],
      messageRegex:
        '(?s).*(?:expect\\([^)]*\\)\\.|Timed out \\d+ms waiting for expect\\(|\\bAssertionError\\b|\\bERR_ASSERTION\\b).*',
    },
    {
      name: REPORT_CATEGORY_LABELS.SCRIPT_ERROR,
      matchedStatuses: [Status.FAILED, Status.BROKEN],
      messageRegex:
        '(?s).*(?:\\bTimeoutError\\b|Timeout \\d+ms exceeded|Test timeout of \\d+ms exceeded|strict mode violation|Target page, context or browser has been closed|Target closed|Session closed|waiting for locator\\(|waiting for navigation|element is not attached|intercepts pointer events).*',
    },
    {
      name: REPORT_CATEGORY_LABELS.FEATURE_BUG,
      matchedStatuses: [Status.FAILED],
      messageRegex: '(?s).*',
    },
    {
      name: REPORT_CATEGORY_LABELS.SCRIPT_ERROR,
      matchedStatuses: [Status.BROKEN],
      messageRegex: '(?s).*',
    },
  ];
}

/**
 * Resolves sanitized environment metadata for Allure's Environment widget.
 *
 * URL values are normalized and stripped of sensitive credentials or query
 * parameters before being returned.
 *
 * @param env - Environment variable map to read from (defaults to `process.env`).
 * @returns Sanitized {@link AllureEnvironmentInfo} map.
 * @throws {Error} When `BASE_URL`, `API_BASE_URL`, or `PW_WORKERS`/`WORKERS` contains an invalid value.
 */
export function getAllureEnvironmentInfo(
  env: NodeJS.ProcessEnv = process.env
): AllureEnvironmentInfo {
  const baseUrl = parseUrl(
    env.BASE_URL,
    'http://localhost:3000',
    'BASE_URL',
    ['http:', 'https:']
  );
  const apiBaseUrl = parseUrl(
    env.API_BASE_URL,
    baseUrl,
    'API_BASE_URL',
    ['http:', 'https:']
  );
  const workers = resolveWorkerCount(
    env.PW_WORKERS?.trim() ? env.PW_WORKERS : env.WORKERS,
    isCIEnvironment(env.CI)
  );

  return {
    test_env: env.TEST_ENV?.trim() || 'local',
    base_url: sanitizeUrl(baseUrl),
    api_base_url: sanitizeUrl(apiBaseUrl),
    node_version: process.version,
    os_platform: os.platform(),
    os_release: os.release(),
    workers: String(workers),
  };
}
