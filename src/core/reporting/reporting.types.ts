import type { Status } from 'allure-js-commons';
import type { ReportCategoryLabel } from '../errors/error.types';

/**
 * Declarative Allure failure category classification rule matching Allure's `categories.json` schema.
 */
export interface AllureCategoryRule {
  /** Human-readable category label displayed in Allure's Categories view. */
  readonly name: ReportCategoryLabel;
  /** Allure test statuses matched by this rule. */
  readonly matchedStatuses: Status[];
  /** Optional regex pattern (typically prefixed with `(?s)`) matched against the failure message. */
  readonly messageRegex?: string;
  /** Optional regex pattern (typically prefixed with `(?s)`) matched against the stack trace. */
  readonly traceRegex?: string;
  /** Optional flag indicating whether matching failures are marked flaky. */
  readonly flaky?: boolean;
}

/**
 * Key-value map written to Allure's `environment.properties` report metadata.
 */
export type AllureEnvironmentInfo = Record<string, string>;

/**
 * Options controlling whether error classification metadata is emitted to Allure.
 */
export interface AllureErrorMetadataOptions {
  /** Enables or disables emitting Allure metadata/attachments for a classified error. */
  readonly enabled?: boolean;
}
