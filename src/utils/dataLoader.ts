import fs from 'fs';
import path from 'path';
import { getConfig, type TestEnvironment } from '@config/index';
import { ScriptError, ScriptErrorCode } from '@core/errors';
import type { ILogger } from '@core/logger/logger.types';
import { resolveProjectPath } from './helpers';

/**
 * Type guard predicate verifying whether an unknown value conforms to `T`.
 *
 * @typeParam T - Expected validated data type.
 * @param value - Unknown parsed value to inspect.
 * @returns `true` if `value` satisfies type `T`.
 */
export type TypeGuard<T> = (value: unknown) => value is T;

/**
 * Structured validation outcome returned by a {@link DataValidator}.
 *
 * @typeParam T - Validated data type returned on success.
 */
export type ValidationResult<T> =
  | { readonly valid: true; readonly data: T }
  | { readonly valid: false; readonly errors: readonly string[] };

/**
 * Detailed validator function returning a {@link ValidationResult} with typed data
 * or human-readable validation error messages.
 *
 * @typeParam T - Validated data type.
 * @param value - Unknown parsed value to validate.
 * @returns Structured validation outcome.
 */
export type DataValidator<T> = (value: unknown) => ValidationResult<T>;

/**
 * Schema validator accepted by JSON loading helpers, supporting either a TypeScript
 * {@link TypeGuard} or a structured {@link DataValidator}.
 *
 * @typeParam T - Expected validated data type.
 */
export type DataSchemaValidator<T> = TypeGuard<T> | DataValidator<T>;

/**
 * Options controlling JSON test data loading, path resolution, validation, and logging.
 *
 * @typeParam T - Expected parsed and validated data type.
 */
export interface LoadJsonOptions<T> {
  /** Optional type guard or structured validator applied after JSON parsing. */
  readonly validator?: DataSchemaValidator<T>;
  /** Optional base directory used when resolving relative file paths. */
  readonly baseDir?: string;
  /** Optional character encoding passed to `fs.readFileSync` (defaults to `'utf8'`). */
  readonly encoding?: BufferEncoding;
  /** Optional structured logger used to emit debug diagnostics on load. */
  readonly logger?: ILogger;
}

/**
 * Options controlling environment-aware JSON test data resolution via {@link loadEnvData}.
 *
 * @typeParam T - Expected parsed and validated data type.
 */
export interface LoadEnvDataOptions<T> extends LoadJsonOptions<T> {
  /** Target environment override (defaults to `getConfig().testEnv`). */
  readonly env?: TestEnvironment;
  /** Base data directory override (defaults to `'tests/data'`). */
  readonly dataDir?: string;
  /** Data file extension override (defaults to `'.json'`). */
  readonly extension?: string;
}

/**
 * Builds an error context record containing `source` only when `sourceLabel` is defined.
 */
function buildSourceContext(sourceLabel?: string): Record<string, unknown> {
  return sourceLabel !== undefined ? { source: sourceLabel } : {};
}

/**
 * Extracts a string `code` property from an unknown Node.js error object when present.
 */
function getNodeErrorCode(error: unknown): string | undefined {
  if (error !== null && typeof error === 'object' && 'code' in error) {
    const code = (error as { readonly code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

/**
 * Normalizes a data file extension, defaulting blank or omitted values to `'.json'`
 * and ensuring a leading dot.
 */
function normalizeExtension(extension?: string): string {
  const trimmed = extension?.trim() ?? '';
  if (trimmed === '') {
    return '.json';
  }
  if (trimmed === '.') {
    throw new ScriptError(
      'Data file extension cannot be a standalone dot ".".',
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        context: { extension },
      }
    );
  }
  return trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
}

/**
 * Applies a {@link TypeGuard} or {@link DataValidator} to a parsed JSON value,
 * distinguishing boolean type guards from structured {@link ValidationResult} objects.
 */
function applyValidator<T>(
  parsed: unknown,
  validator: DataSchemaValidator<T>,
  sourceLabel?: string
): T {
  const sourceContext = buildSourceContext(sourceLabel);
  const sourceSuffix = sourceLabel !== undefined ? ` for "${sourceLabel}"` : '';

  let validationOutput: unknown;
  try {
    validationOutput = validator(parsed);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ScriptError(
      `Test data validator threw an error${sourceSuffix}: ${reason}`,
      {
        code: ScriptErrorCode.DATA_VALIDATION_FAILED,
        cause: error,
        context: sourceContext,
      }
    );
  }

  if (typeof validationOutput === 'boolean') {
    if (validationOutput) {
      return parsed as T;
    }

    throw new ScriptError(`Test data failed schema validation${sourceSuffix}.`, {
      code: ScriptErrorCode.DATA_VALIDATION_FAILED,
      context: sourceContext,
    });
  }

  if (
    validationOutput !== null &&
    typeof validationOutput === 'object' &&
    !Array.isArray(validationOutput) &&
    'valid' in validationOutput
  ) {
    const resultRecord = validationOutput as {
      readonly valid?: unknown;
      readonly data?: unknown;
      readonly errors?: unknown;
    };

    if (resultRecord.valid === true && 'data' in resultRecord) {
      return resultRecord.data as T;
    }

    if (
      resultRecord.valid === false &&
      Array.isArray(resultRecord.errors) &&
      resultRecord.errors.every((item): item is string => typeof item === 'string')
    ) {
      const errorSummary =
        resultRecord.errors.length > 0
          ? `: ${resultRecord.errors.join('; ')}`
          : '.';
      throw new ScriptError(
        `Test data failed schema validation${sourceSuffix}${errorSummary}`,
        {
          code: ScriptErrorCode.DATA_VALIDATION_FAILED,
          details: { validationErrors: resultRecord.errors },
          context: sourceContext,
        }
      );
    }
  }

  throw new ScriptError(
    `Test data validator returned an unexpected result${sourceSuffix}.`,
    {
      code: ScriptErrorCode.DATA_VALIDATION_FAILED,
      details: {
        receivedType:
          validationOutput === null ? 'null' : typeof validationOutput,
      },
      context: sourceContext,
    }
  );
}

/**
 * Resolves a relative or absolute test data path against `baseDir` (or `process.cwd()`),
 * wrapping blank-path errors into a {@link ScriptError} with code {@link ScriptErrorCode.INVALID_TEST_DATA}.
 *
 * @param filePath - Relative or absolute test data file or directory path.
 * @param baseDir - Optional base directory for resolving relative paths.
 * @returns Resolved absolute path.
 * @throws {ScriptError} With code {@link ScriptErrorCode.INVALID_TEST_DATA} when `filePath` is blank.
 */
export function resolveDataPath(filePath: string, baseDir?: string): string {
  try {
    return resolveProjectPath(filePath, baseDir);
  } catch (error: unknown) {
    const reason =
      error instanceof Error && error.message.trim() !== ''
        ? error.message
        : 'Data path must be a non-empty string.';

    throw new ScriptError(`Invalid test data path: ${reason}`, {
      code: ScriptErrorCode.INVALID_TEST_DATA,
      cause: error,
      context: { filePath },
    });
  }
}

/**
 * Parses a JSON string and optionally validates the parsed value with a {@link TypeGuard}
 * or {@link DataValidator}.
 *
 * @typeParam T - Expected parsed and validated data type.
 * @param rawJson - Non-empty JSON string to parse.
 * @param validator - Optional type guard or structured validator function.
 * @param sourceLabel - Optional label (such as a file path) attached to error context.
 * @returns Parsed (and optionally validated) data typed as `T`.
 * @throws {ScriptError} With code {@link ScriptErrorCode.INVALID_TEST_DATA} when `rawJson` is blank or malformed JSON.
 * @throws {ScriptError} With code {@link ScriptErrorCode.DATA_VALIDATION_FAILED} when validation fails or throws.
 */
export function parseJsonWithGuard<T = unknown>(
  rawJson: string,
  validator?: DataSchemaValidator<T>,
  sourceLabel?: string
): T {
  const sourceContext = buildSourceContext(sourceLabel);
  const sourceSuffix = sourceLabel !== undefined ? ` from "${sourceLabel}"` : '';

  if (typeof rawJson !== 'string' || rawJson.trim() === '') {
    throw new ScriptError(
      `Invalid JSON test data${sourceSuffix}: input must be a non-empty JSON string.`,
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        context: sourceContext,
      }
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ScriptError(
      `Failed to parse JSON test data${sourceSuffix}: ${reason}`,
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        cause: error,
        context: sourceContext,
      }
    );
  }

  if (validator === undefined) {
    return parsed as T;
  }

  return applyValidator(parsed, validator, sourceLabel);
}

/**
 * Synchronously loads and parses a JSON test data file, optionally validating its contents
 * and emitting a debug log record when a logger is supplied.
 *
 * @typeParam T - Expected parsed and validated data type.
 * @param filePath - Relative or absolute path to the JSON data file.
 * @param validatorOrOptions - Either a {@link DataSchemaValidator} function or a {@link LoadJsonOptions} object.
 * @returns Parsed (and optionally validated) JSON data typed as `T`.
 * @throws {ScriptError} With code {@link ScriptErrorCode.DATA_FILE_NOT_FOUND} when the file does not exist (`ENOENT`).
 * @throws {ScriptError} With code {@link ScriptErrorCode.INVALID_TEST_DATA} when path resolution, file reading, or JSON parsing fails.
 * @throws {ScriptError} With code {@link ScriptErrorCode.DATA_VALIDATION_FAILED} when schema validation fails.
 */
export function loadJsonData<T = unknown>(
  filePath: string,
  validatorOrOptions?: DataSchemaValidator<T> | LoadJsonOptions<T>
): T {
  const options: LoadJsonOptions<T> =
    typeof validatorOrOptions === 'function'
      ? { validator: validatorOrOptions }
      : (validatorOrOptions ?? {});

  const resolvedPath = resolveDataPath(filePath, options.baseDir);

  let rawJson: string;
  try {
    rawJson = fs.readFileSync(resolvedPath, options.encoding ?? 'utf8');
  } catch (error: unknown) {
    const nodeErrorCode = getNodeErrorCode(error);
    const reason = error instanceof Error ? error.message : String(error);

    if (nodeErrorCode === 'ENOENT') {
      throw new ScriptError(`Test data file not found: "${resolvedPath}".`, {
        code: ScriptErrorCode.DATA_FILE_NOT_FOUND,
        cause: error,
        context: { filePath: resolvedPath },
      });
    }

    throw new ScriptError(
      `Failed to read test data file "${resolvedPath}": ${reason}`,
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        cause: error,
        context: {
          filePath: resolvedPath,
          ...(nodeErrorCode !== undefined ? { errorCode: nodeErrorCode } : {}),
        },
      }
    );
  }

  const parsed = parseJsonWithGuard<T>(rawJson, options.validator, resolvedPath);

  options.logger?.debug(`Loaded JSON test data from "${resolvedPath}".`, {
    scope: 'DATA',
    metadata: {
      filePath: resolvedPath,
      validated: options.validator !== undefined,
    },
  });

  return parsed;
}

/**
 * Loads environment-specific JSON test data (`<dataDir>/<baseName>.<env><ext>`), falling back
 * to `<dataDir>/<baseName><ext>` only when the environment-specific file does not exist.
 *
 * If the environment-specific file exists and fails reading, parsing, or validation, the error
 * is thrown immediately without falling back to the default file.
 *
 * @typeParam T - Expected parsed and validated data type.
 * @param baseName - Logical dataset base name (e.g., `'users'`).
 * @param options - Optional environment, data directory, extension, validator, encoding, and logger settings.
 * @returns Parsed (and optionally validated) JSON data typed as `T`.
 * @throws {ScriptError} With code {@link ScriptErrorCode.CONFIG_INVALID} when `options.env` is omitted and runtime environment configuration is invalid.
 * @throws {ScriptError} With code {@link ScriptErrorCode.INVALID_TEST_DATA} when `baseName`, paths, or JSON content are invalid.
 * @throws {ScriptError} With code {@link ScriptErrorCode.DATA_FILE_NOT_FOUND} when neither candidate file exists.
 * @throws {ScriptError} With code {@link ScriptErrorCode.DATA_VALIDATION_FAILED} when schema validation fails.
 */
export function loadEnvData<T = unknown>(
  baseName: string,
  options?: LoadEnvDataOptions<T>
): T {
  const trimmedBaseName = typeof baseName === 'string' ? baseName.trim() : '';
  if (trimmedBaseName === '') {
    throw new ScriptError(
      'Environment data base name must be a non-empty string.',
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        context: { baseName },
      }
    );
  }

  const env: TestEnvironment = options?.env ?? getConfig().testEnv;
  const dataDir =
    options?.dataDir !== undefined
      ? resolveDataPath(options.dataDir, options.baseDir)
      : resolveDataPath(path.join('tests', 'data'), options?.baseDir);
  const extension = normalizeExtension(options?.extension);

  const envFilePath = path.join(dataDir, `${trimmedBaseName}.${env}${extension}`);
  const defaultFilePath = path.join(dataDir, `${trimmedBaseName}${extension}`);

  const jsonOptions: LoadJsonOptions<T> = {
    ...(options?.validator !== undefined
      ? { validator: options.validator }
      : {}),
    ...(options?.encoding !== undefined
      ? { encoding: options.encoding }
      : {}),
    ...(options?.logger !== undefined ? { logger: options.logger } : {}),
  };

  if (fs.existsSync(envFilePath)) {
    options?.logger?.debug(
      `Resolved environment-specific test data file "${envFilePath}" for environment "${env}".`,
      {
        scope: 'DATA',
        metadata: {
          baseName: trimmedBaseName,
          env,
          filePath: envFilePath,
        },
      }
    );
    return loadJsonData<T>(envFilePath, jsonOptions);
  }

  if (fs.existsSync(defaultFilePath)) {
    options?.logger?.debug(
      `Environment-specific test data file "${envFilePath}" not found; falling back to "${defaultFilePath}".`,
      {
        scope: 'DATA',
        metadata: {
          baseName: trimmedBaseName,
          env,
          envFilePath,
          filePath: defaultFilePath,
        },
      }
    );
    return loadJsonData<T>(defaultFilePath, jsonOptions);
  }

  throw new ScriptError(
    `Test data file not found for "${trimmedBaseName}" (env: "${env}"). Candidate paths checked: "${envFilePath}", "${defaultFilePath}".`,
    {
      code: ScriptErrorCode.DATA_FILE_NOT_FOUND,
      context: {
        baseName: trimmedBaseName,
        env,
        envFilePath,
        defaultFilePath,
        candidatePaths: [envFilePath, defaultFilePath],
      },
    }
  );
}
