import { FrameworkError } from './frameworkError';
import {
  FeatureBugCode,
  type FrameworkErrorOptions,
} from './error.types';

/**
 * Construction options accepted by {@link FeatureBugError}.
 */
export type FeatureBugErrorOptions = FrameworkErrorOptions<FeatureBugCode>;

/**
 * Represents an application defect, failed functional assertion, unexpected HTTP status,
 * contract mismatch, or protocol violation.
 */
export class FeatureBugError extends FrameworkError {
  /** Machine-readable classification category identifier (`'FEATURE_BUG'`). */
  declare readonly category: 'FEATURE_BUG';
  /** Human-readable report label (`'Feature Bug'`). */
  declare readonly categoryLabel: 'Feature Bug';
  /** Specific feature bug code classifying the defect. */
  declare readonly code: FeatureBugCode;

  /**
   * Creates a new {@link FeatureBugError} with sanitized message, context, details, and steps.
   *
   * @param message - Human-readable error message (embedded secrets are masked).
   * @param options - Optional feature bug code, context, reproduction steps, details, cause, and timestamp.
   */
  constructor(message: string, options: FeatureBugErrorOptions = {}) {
    const resolvedOptions = options ?? {};
    super('FEATURE_BUG', message, {
      ...resolvedOptions,
      code: resolvedOptions.code ?? FeatureBugCode.UNKNOWN_FEATURE_BUG,
    });
  }
}
