export { LOG_LEVEL_PRIORITY, LOG_LEVELS } from './logger.types';
export type {
  ActiveLogLevel,
  ILogger,
  KnownLogScope,
  LogCallOptions,
  LogEntry,
  LogLevel,
  LogMetadata,
  LogScope,
  LoggerOptions,
  LoggerTestContext,
} from './logger.types';

export {
  StructuredLogger,
  createLogger,
  formatLogEntriesAsText,
  formatLogEntry,
} from './structuredLogger';

export {
  attachFailureArtifacts,
  attachLogsToTest,
  capturePageDiagnostics,
} from './traceAttachmentHelper';
export type {
  AttachLogsOptions,
  FailureArtifactOptions,
  FailureArtifactsSummary,
  ScreenshotStatus,
} from './traceAttachmentHelper';
