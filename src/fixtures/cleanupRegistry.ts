import { ScriptError, ScriptErrorCode } from '@core/errors';
import type { ILogger } from '@core/logger';
import { maskStringSecrets } from '@utils/index';

const CLEANUP_DEFAULT_LABEL_PREFIX = 'cleanup-task-' as const;
const UNREADABLE_ERROR_MESSAGE = '[Unreadable error message]' as const;
const UNSTRINGIFIABLE_ERROR_MESSAGE = '[Unstringifiable error]' as const;

/**
 * Synchronous or asynchronous cleanup callback executed during test teardown.
 */
export type CleanupTask = () => Promise<void> | void;

/**
 * Sanitized failure record captured when an individual cleanup hook throws or rejects.
 */
export interface CleanupErrorRecord {
  /** Descriptive label identifying the failed cleanup task. */
  readonly label: string;
  /** Zero-based execution index of the failed task within the drained LIFO run. */
  readonly index: number;
  /** Secret-masked error message extracted from the thrown value. */
  readonly message: string;
  /** Original error or rejection value thrown by the cleanup task. */
  readonly error: unknown;
}

/**
 * Aggregate execution summary returned by {@link ICleanupRegistry.runAll}.
 */
export interface CleanupSummary {
  /** Total number of cleanup tasks drained and attempted. */
  readonly totalTasks: number;
  /** Number of cleanup tasks that completed without throwing or rejecting. */
  readonly succeededCount: number;
  /** Number of cleanup tasks that threw or rejected. */
  readonly failedCount: number;
  /** Ordered list of sanitized error records for failed cleanup tasks. */
  readonly errors: readonly CleanupErrorRecord[];
}

/**
 * Contract for a per-test LIFO cleanup registry that isolates hook failures during teardown.
 */
export interface ICleanupRegistry {
  /**
   * Registers a synchronous or asynchronous cleanup callback to run during teardown.
   *
   * @param task - Cleanup function invoked during {@link runAll}.
   * @param label - Optional descriptive label used in logs and error records.
   */
  registerCleanup(task: CleanupTask, label?: string): void;

  /**
   * Drains and executes all registered cleanup tasks in strict LIFO order.
   *
   * @returns Summary detailing executed, succeeded, and failed cleanup tasks.
   */
  runAll(): Promise<CleanupSummary>;

  /**
   * Returns the number of queued cleanup tasks awaiting execution.
   *
   * @returns Current count of registered cleanup tasks.
   */
  size(): number;

  /**
   * Removes all queued cleanup tasks without executing them.
   */
  clear(): void;
}

/**
 * Internal queue entry pairing a validated cleanup callback with its resolved label.
 */
interface RegisteredCleanupTask {
  readonly task: CleanupTask;
  readonly label: string;
}

/**
 * Safely extracts and masks a human-readable error message from an unknown thrown value.
 */
function extractMaskedErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    try {
      const rawMessage = error.message;
      const normalized =
        typeof rawMessage === 'string'
          ? rawMessage
          : rawMessage === undefined || rawMessage === null
            ? ''
            : String(rawMessage);
      return maskStringSecrets(normalized);
    } catch {
      return UNREADABLE_ERROR_MESSAGE;
    }
  }

  if (typeof error === 'string') {
    return maskStringSecrets(error);
  }

  try {
    return maskStringSecrets(String(error));
  } catch {
    return UNSTRINGIFIABLE_ERROR_MESSAGE;
  }
}

/**
 * Per-test cleanup registry executing registered teardown hooks in strict LIFO order.
 *
 * Isolates individual task failures so one broken hook never aborts remaining cleanup hooks
 * and never throws over the primary test outcome.
 */
export class CleanupRegistry implements ICleanupRegistry {
  private readonly tasks: RegisteredCleanupTask[] = [];
  private readonly logger: ILogger | undefined;

  /**
   * Creates a new {@link CleanupRegistry}, optionally binding a `'FIXTURE'`-scoped child logger.
   *
   * @param logger - Optional framework logger used to create a `'FIXTURE'` child logger.
   */
  constructor(logger?: ILogger) {
    this.logger = logger?.child('FIXTURE');
  }

  /**
   * Registers a cleanup callback for LIFO teardown execution.
   *
   * Falls back to `'cleanup-task-<1-based-index>'` when `label` is omitted or blank.
   *
   * @param task - Synchronous or asynchronous cleanup callback function.
   * @param label - Optional human-readable label for logs and failure records.
   * @throws {ScriptError} With code {@link ScriptErrorCode.INVALID_TEST_DATA} if `task` is not a function.
   */
  registerCleanup(task: CleanupTask, label?: string): void {
    if (typeof task !== 'function') {
      throw new ScriptError(
        'Invalid cleanup task: expected a function callback.',
        {
          code: ScriptErrorCode.INVALID_TEST_DATA,
          context: {
            receivedType: task === null ? 'null' : typeof task,
            ...(label !== undefined ? { label } : {}),
          },
        }
      );
    }

    const trimmedLabel = typeof label === 'string' ? label.trim() : '';
    const resolvedLabel =
      trimmedLabel !== ''
        ? trimmedLabel
        : `${CLEANUP_DEFAULT_LABEL_PREFIX}${this.tasks.length + 1}`;

    this.tasks.push({
      task,
      label: resolvedLabel,
    });

    this.safeLog('debug', `Registered cleanup task "${resolvedLabel}".`, {
      label: resolvedLabel,
      pendingCount: this.tasks.length,
    });
  }

  /**
   * Drains all registered cleanup tasks and executes them sequentially in strict LIFO order.
   *
   * Every task runs inside its own `try/catch` block so failures are captured in the returned
   * {@link CleanupSummary} with secret-masked messages and never propagate or abort subsequent hooks.
   * Repeated calls after draining are idempotent and return an empty summary.
   *
   * @returns Summary of total, succeeded, and failed cleanup tasks plus masked error records.
   */
  async runAll(): Promise<CleanupSummary> {
    const tasksToRun = this.tasks.splice(0, this.tasks.length).reverse();
    const totalTasks = tasksToRun.length;

    if (totalTasks === 0) {
      this.safeLog('debug', 'No cleanup tasks registered; skipping teardown.');
      return {
        totalTasks: 0,
        succeededCount: 0,
        failedCount: 0,
        errors: [],
      };
    }

    this.safeLog(
      'debug',
      `Executing ${totalTasks} cleanup task(s) in LIFO order.`,
      { totalTasks }
    );

    const errors: CleanupErrorRecord[] = [];
    let succeededCount = 0;

    for (let index = 0; index < totalTasks; index++) {
      const entry = tasksToRun[index];
      if (entry === undefined) {
        continue;
      }

      try {
        await entry.task();
        succeededCount += 1;
        this.safeLog('debug', `Cleanup task "${entry.label}" succeeded.`, {
          label: entry.label,
          index,
        });
      } catch (error: unknown) {
        const maskedMessage = extractMaskedErrorMessage(error);
        errors.push({
          label: entry.label,
          index,
          message: maskedMessage,
          error,
        });
        this.safeLog(
          'warn',
          `Cleanup task "${entry.label}" failed: ${maskedMessage}`,
          {
            label: entry.label,
            index,
            errorMessage: maskedMessage,
          }
        );
      }
    }

    const failedCount = errors.length;
    if (failedCount > 0) {
      this.safeLog(
        'warn',
        `Cleanup run finished with ${failedCount} failure(s) out of ${totalTasks} task(s).`,
        { totalTasks, succeededCount, failedCount }
      );
    } else {
      this.safeLog(
        'debug',
        `Cleanup run finished successfully (${succeededCount}/${totalTasks}).`,
        { totalTasks, succeededCount, failedCount }
      );
    }

    return {
      totalTasks,
      succeededCount,
      failedCount,
      errors,
    };
  }

  /**
   * Returns the number of queued cleanup tasks currently registered.
   *
   * @returns Count of pending cleanup tasks.
   */
  size(): number {
    return this.tasks.length;
  }

  /**
   * Clears all pending cleanup tasks without executing them.
   */
  clear(): void {
    const clearedCount = this.tasks.length;
    this.tasks.length = 0;

    if (clearedCount > 0) {
      this.safeLog('debug', `Cleared ${clearedCount} pending cleanup task(s).`, {
        clearedCount,
      });
    }
  }

  /**
   * Emits a best-effort log record while suppressing any logger failures during teardown.
   */
  private safeLog(
    level: 'debug' | 'warn',
    message: string,
    metadata?: Record<string, unknown>
  ): void {
    if (this.logger === undefined) {
      return;
    }

    try {
      const safeMessage = maskStringSecrets(message);
      const options = metadata !== undefined ? { metadata } : undefined;
      if (level === 'warn') {
        this.logger.warn(safeMessage, options);
      } else {
        this.logger.debug(safeMessage, options);
      }
    } catch {
      // Suppress logging errors so teardown never throws or aborts remaining hooks.
    }
  }
}
