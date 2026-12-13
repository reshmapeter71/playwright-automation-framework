import { FrameworkError } from './frameworkError';
import {
  ScriptErrorCode,
  type FrameworkErrorOptions,
} from './error.types';

/**
 * Construction options accepted by {@link ScriptError}.
 */
export type ScriptErrorOptions = FrameworkErrorOptions<ScriptErrorCode>;

/**
 * Represents a test-automation script, locator, test-data, or framework configuration error
 * rather than an application defect.
 */
export class ScriptError extends FrameworkError {
  /** Machine-readable classification category identifier (`'SCRIPT_ERROR'`). */
  declare readonly category: 'SCRIPT_ERROR';
  /** Human-readable report label (`'Script Error'`). */
  declare readonly categoryLabel: 'Script Error';
  /** Specific script error code classifying the failure. */
  declare readonly code: ScriptErrorCode;

  /**
   * Creates a new {@link ScriptError} with sanitized message, context, details, and steps.
   *
   * @param message - Human-readable error message (embedded secrets are masked).
   * @param options - Optional script error code, context, reproduction steps, details, cause, and timestamp.
   */
  constructor(message: string, options: ScriptErrorOptions = {}) {
    const resolvedOptions = options ?? {};
    super('SCRIPT_ERROR', message, {
      ...resolvedOptions,
      code: resolvedOptions.code ?? ScriptErrorCode.UNKNOWN_SCRIPT_ERROR,
    });
  }
}
