export {
  ERROR_CATEGORIES,
  FeatureBugCode,
  REPORT_CATEGORY_LABELS,
  ScriptErrorCode,
} from './error.types';
export type {
  ErrorCategory,
  ErrorCode,
  ErrorContext,
  FrameworkErrorOptions,
  ReportCategoryLabel,
  SerializedCause,
  SerializedErrorCause,
  SerializedFrameworkError,
} from './error.types';

export { FrameworkError } from './frameworkError';

export { ScriptError } from './scriptError';
export type { ScriptErrorOptions } from './scriptError';

export { FeatureBugError } from './featureBugError';
export type { FeatureBugErrorOptions } from './featureBugError';

export {
  classifyError,
  getErrorClassification,
  isFeatureBugError,
  isFrameworkError,
  isScriptError,
} from './errorClassifier';
export type {
  ClassifyErrorOptions,
  ErrorClassificationResult,
} from './errorClassifier';

export {
  attachErrorClassification,
  buildErrorReportPayload,
  tagTestWithError,
} from './errorReporter';
export type { AttachErrorClassificationOptions } from './errorReporter';
