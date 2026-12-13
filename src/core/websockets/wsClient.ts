import WebSocket, { type ClientOptions, type RawData } from 'ws';
import { getConfig, type RuntimeConfig } from '@config/index';
import {
  FeatureBugCode,
  FeatureBugError,
  ScriptError,
  ScriptErrorCode,
  attachErrorClassification,
  isFrameworkError,
} from '@core/errors';
import type { ILogger } from '@core/logger';
import type { IAuthProvider } from '@utils/auth.types';
import type { DataSchemaValidator, ValidationResult } from '@utils/dataLoader';
import {
  joinUrl,
  maskSensitiveData,
  maskStringSecrets,
  sanitizeRecord,
  sanitizeUrl,
} from '@utils/index';
import type {
  IWebSocketClient,
  WebSocketClientOptions,
  WebSocketConnectionState,
  WebSocketConnectOptions,
  WebSocketMessageFrame,
  WebSocketMessagePredicate,
  WebSocketTransport,
  WebSocketTransportFactory,
  WebSocketWaitOptions,
} from './ws.types';

const DEFAULT_MAX_BUFFERED_MESSAGES = 1000;
const DEFAULT_CLOSE_CODE = 1000;
const DEFAULT_CLOSE_REASON = 'Normal closure' as const;
const MAX_CLOSE_WAIT_MS = 2_000;
const MAX_PAYLOAD_PREVIEW_LENGTH = 500;
const WS_OPEN_READY_STATE = 1;
const WS_CLOSED_READY_STATE = 3;
const URL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const WS_SCHEME_PATTERN = /^wss?:\/\//i;

interface PendingWaiter {
  readonly predicate: WebSocketMessagePredicate | undefined;
  readonly resolve: (frame: WebSocketMessageFrame<unknown>) => void;
  readonly reject: (error: unknown) => void;
  readonly cleanup: () => void;
}

/**
 * Extracts a secret-masked human-readable message from an unknown thrown value.
 */
function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return maskStringSecrets(error.message);
  }
  try {
    return maskStringSecrets(String(error));
  } catch {
    return 'Unknown error';
  }
}

/**
 * Truncates and sanitizes raw text payloads for compact diagnostic previews.
 */
function buildPayloadPreview(rawText: string): string {
  const masked = maskStringSecrets(rawText);
  if (masked.length <= MAX_PAYLOAD_PREVIEW_LENGTH) {
    return masked;
  }
  return `${masked.slice(0, MAX_PAYLOAD_PREVIEW_LENGTH)}... [truncated ${masked.length - MAX_PAYLOAD_PREVIEW_LENGTH} chars]`;
}

/**
 * Decodes `ws` inbound frame data (`RawData | string`) into a UTF-8 string.
 */
function decodeRawData(data: RawData | string): string {
  if (typeof data === 'string') {
    return data;
  }
  if (Buffer.isBuffer(data)) {
    return data.toString('utf8');
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString('utf8');
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data).toString('utf8');
  }
  return String(data);
}

/**
 * Attempts `JSON.parse(rawText)` and falls back to the raw UTF-8 string when not valid JSON.
 */
function tryParseJsonOrRaw(rawText: string): unknown {
  try {
    return JSON.parse(rawText);
  } catch {
    return rawText;
  }
}

/**
 * Validates that a candidate string is a well-formed `ws:` or `wss:` URL with a non-empty host.
 */
function validateWebSocketUrl(
  rawUrl: string,
  errorCode: ScriptErrorCode,
  fieldLabel: string
): string {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    throw new ScriptError(
      `Invalid WebSocket ${fieldLabel}: expected a non-empty ws:// or wss:// URL.`,
      {
        code: errorCode,
        context: { field: fieldLabel },
      }
    );
  }

  const trimmed = rawUrl.trim();
  const safeUrl = sanitizeUrl(trimmed);

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (error: unknown) {
    throw new ScriptError(
      `Invalid WebSocket ${fieldLabel} "${safeUrl}": ${getErrorMessage(error)}`,
      {
        code: errorCode,
        cause: error,
        context: { field: fieldLabel, url: safeUrl },
      }
    );
  }

  if (
    (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') ||
    parsed.host === ''
  ) {
    throw new ScriptError(
      `Invalid WebSocket ${fieldLabel} "${safeUrl}": protocol must be "ws:" or "wss:" with a valid host.`,
      {
        code: errorCode,
        context: {
          field: fieldLabel,
          url: safeUrl,
          protocol: parsed.protocol,
        },
      }
    );
  }

  return trimmed;
}

/**
 * Resolves a connection target from `baseUrl` and an optional relative path or explicit `ws:`/`wss:` URL.
 */
function resolveWebSocketUrl(baseUrl: string, pathOrUrl?: string): string {
  if (pathOrUrl === undefined) {
    return baseUrl;
  }

  if (typeof pathOrUrl !== 'string' || pathOrUrl.trim() === '') {
    throw new ScriptError(
      'WebSocket pathOrUrl must be a non-empty relative path or ws:// / wss:// URL when provided.',
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        context: { pathOrUrl: pathOrUrl === undefined ? undefined : String(pathOrUrl) },
      }
    );
  }

  const trimmed = pathOrUrl.trim();
  if (URL_SCHEME_PATTERN.test(trimmed)) {
    if (!WS_SCHEME_PATTERN.test(trimmed)) {
      throw new ScriptError(
        `Invalid WebSocket URL "${sanitizeUrl(trimmed)}": only ws:// and wss:// protocols are supported.`,
        {
          code: ScriptErrorCode.INVALID_TEST_DATA,
          context: { url: sanitizeUrl(trimmed) },
        }
      );
    }
    return validateWebSocketUrl(
      trimmed,
      ScriptErrorCode.INVALID_TEST_DATA,
      'URL'
    );
  }

  let joined: string;
  try {
    joined = joinUrl(baseUrl, trimmed);
  } catch (error: unknown) {
    throw new ScriptError(
      `Failed to resolve WebSocket URL from baseUrl and path "${sanitizeUrl(trimmed)}": ${getErrorMessage(error)}`,
      {
        code: ScriptErrorCode.INVALID_TEST_DATA,
        cause: error,
        context: { baseUrl: sanitizeUrl(baseUrl), path: sanitizeUrl(trimmed) },
      }
    );
  }

  return validateWebSocketUrl(joined, ScriptErrorCode.INVALID_TEST_DATA, 'URL');
}

/**
 * Validates a header record and returns a normalized shallow copy with trimmed non-empty keys.
 */
function normalizeHeaderRecord(
  headers: unknown,
  sourceName: string,
  errorCode: ScriptErrorCode
): Record<string, string> {
  if (headers === undefined) {
    return {};
  }

  if (headers === null || typeof headers !== 'object' || Array.isArray(headers)) {
    throw new ScriptError(
      `Invalid WebSocket ${sourceName}: expected a plain key-value header record.`,
      {
        code: errorCode,
        context: { source: sourceName },
      }
    );
  }

  const normalized: Record<string, string> = {};
  for (const [rawKey, value] of Object.entries(headers)) {
    const trimmedKey = rawKey.trim();
    if (trimmedKey === '') {
      throw new ScriptError(
        `Invalid WebSocket ${sourceName}: header names must be non-empty strings.`,
        {
          code: errorCode,
          context: { source: sourceName },
        }
      );
    }

    if (typeof value !== 'string') {
      throw new ScriptError(
        `Invalid WebSocket ${sourceName}: header "${trimmedKey}" value must be a string.`,
        {
          code: errorCode,
          context: { source: sourceName, headerKey: trimmedKey },
        }
      );
    }

    Object.defineProperty(normalized, trimmedKey, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return normalized;
}

/**
 * Merges header records left-to-right using case-insensitive key deduplication while
 * preserving the winning header key's casing.
 */
function mergeHeadersCaseInsensitively(
  ...sources: ReadonlyArray<Readonly<Record<string, string>> | undefined>
): Record<string, string> {
  const deduped = new Map<string, { readonly key: string; readonly value: string }>();

  for (const source of sources) {
    if (source === undefined) {
      continue;
    }

    for (const [key, value] of Object.entries(source)) {
      const trimmedKey = key.trim();
      if (trimmedKey === '') {
        continue;
      }
      deduped.set(trimmedKey.toLowerCase(), { key: trimmedKey, value });
    }
  }

  const merged: Record<string, string> = {};
  for (const entry of deduped.values()) {
    Object.defineProperty(merged, entry.key, {
      value: entry.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return merged;
}

/**
 * Checks whether an unknown validator return value conforms to {@link ValidationResult}.
 */
function isValidationResult<T>(value: unknown): value is ValidationResult<T> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const record = value as {
    readonly valid?: unknown;
    readonly data?: unknown;
    readonly errors?: unknown;
  };

  if (record.valid === true) {
    return 'data' in record;
  }

  if (record.valid === false) {
    return (
      Array.isArray(record.errors) &&
      record.errors.every((item): item is string => typeof item === 'string')
    );
  }

  return false;
}

/**
 * Applies a {@link DataSchemaValidator} (`TypeGuard<T>` or `DataValidator<T>`) to a parsed
 * JSON WebSocket payload, throwing classified errors on schema failure or invalid validator shape.
 */
function applyFrameValidator<T>(
  parsedPayload: unknown,
  validator: DataSchemaValidator<T>,
  frameSequence: number,
  descriptionSuffix: string,
  baseContext: Readonly<Record<string, unknown>>
): T {
  let validationOutput: unknown;
  try {
    validationOutput = validator(parsedPayload);
  } catch (error: unknown) {
    throw new ScriptError(
      `WebSocket message validator threw an error on frame #${frameSequence}${descriptionSuffix}: ${getErrorMessage(error)}`,
      {
        code: ScriptErrorCode.DATA_VALIDATION_FAILED,
        cause: error,
        context: baseContext,
      }
    );
  }

  if (typeof validationOutput === 'boolean') {
    if (validationOutput) {
      return parsedPayload as T;
    }

    throw new FeatureBugError(
      `WebSocket message frame #${frameSequence} failed schema validation${descriptionSuffix}.`,
      {
        code: FeatureBugCode.WEBSOCKET_UNEXPECTED_PAYLOAD,
        context: baseContext,
        details: {
          validationErrors: ['Payload failed schema type guard validation.'],
          frameSequence,
          payloadPreview: maskSensitiveData(parsedPayload),
        },
      }
    );
  }

  if (isValidationResult<T>(validationOutput)) {
    if (validationOutput.valid) {
      return validationOutput.data;
    }

    const errorSummary =
      validationOutput.errors.length > 0
        ? `: ${validationOutput.errors.join('; ')}`
        : '.';
    throw new FeatureBugError(
      `WebSocket message frame #${frameSequence} failed schema validation${descriptionSuffix}${errorSummary}`,
      {
        code: FeatureBugCode.WEBSOCKET_UNEXPECTED_PAYLOAD,
        context: baseContext,
        details: {
          validationErrors: validationOutput.errors,
          frameSequence,
          payloadPreview: maskSensitiveData(parsedPayload),
        },
      }
    );
  }

  throw new ScriptError(
    `WebSocket message validator returned an invalid result shape on frame #${frameSequence}${descriptionSuffix}.`,
    {
      code: ScriptErrorCode.DATA_VALIDATION_FAILED,
      context: baseContext,
      details: {
        receivedType:
          validationOutput === null ? 'null' : typeof validationOutput,
        frameSequence,
      },
    }
  );
}

/**
 * Validates and optionally JSON-parses a matched {@link WebSocketMessageFrame} against
 * {@link WebSocketWaitOptions}.
 */
function validateWebSocketFrame<T>(
  frame: WebSocketMessageFrame<unknown>,
  options: WebSocketWaitOptions<T>,
  sanitizedUrl: string
): WebSocketMessageFrame<T> {
  const requiresJson =
    options.parseJson === true || options.validator !== undefined;
  const descriptionSuffix =
    options.description !== undefined && options.description.trim() !== ''
      ? ` (${options.description.trim()})`
      : '';

  const baseContext = {
    url: sanitizedUrl,
    frameSequence: frame.sequence,
    ...(options.description !== undefined
      ? { description: options.description }
      : {}),
  };

  let parsedPayload: unknown = frame.data;

  if (requiresJson) {
    try {
      parsedPayload = JSON.parse(frame.rawText);
    } catch (error: unknown) {
      throw new FeatureBugError(
        `WebSocket message frame #${frame.sequence} is not valid JSON${descriptionSuffix}: ${getErrorMessage(error)}`,
        {
          code: FeatureBugCode.WEBSOCKET_UNEXPECTED_PAYLOAD,
          cause: error,
          context: baseContext,
          details: {
            frameSequence: frame.sequence,
            isBinary: frame.isBinary,
            payloadPreview: buildPayloadPreview(frame.rawText),
          },
        }
      );
    }
  } else if (options.parseJson === false) {
    return Object.freeze({
      ...frame,
      data: frame.rawText as T,
    });
  }

  if (options.validator === undefined) {
    return requiresJson
      ? Object.freeze({
          ...frame,
          data: parsedPayload as T,
        })
      : (frame as WebSocketMessageFrame<T>);
  }

  const validatedData = applyFrameValidator<T>(
    parsedPayload,
    options.validator,
    frame.sequence,
    descriptionSuffix,
    baseContext
  );

  return Object.freeze({
    ...frame,
    data: validatedData,
  });
}

/**
 * Terminates a transport instance safely while suppressing errors on already-disposed sockets.
 */
function safeTerminateTransport(transport: WebSocketTransport): void {
  try {
    transport.terminate();
  } catch {
    // Ignore terminate errors on already-closed or mocked transports.
  }
}

/**
 * Appends a frame to a bounded buffer, evicting the oldest frame when capacity is reached.
 */
function appendBoundedFrame(
  buffer: WebSocketMessageFrame<unknown>[],
  frame: WebSocketMessageFrame<unknown>,
  maxSize: number
): void {
  if (buffer.length >= maxSize) {
    buffer.shift();
  }
  buffer.push(frame);
}

/**
 * Default {@link WebSocketTransportFactory} wrapping the `ws` library's `WebSocket` client.
 */
const createDefaultTransport: WebSocketTransportFactory = (
  url: string,
  protocols: string | string[] | undefined,
  options: ClientOptions
): WebSocketTransport => {
  const socket =
    protocols !== undefined
      ? new WebSocket(url, protocols, options)
      : new WebSocket(url, options);

  return {
    get readyState(): number {
      return socket.readyState;
    },
    send(data: string | Buffer, callback?: (error?: Error) => void): void {
      socket.send(data, callback);
    },
    close(code?: number, data?: string): void {
      socket.close(code, data);
    },
    terminate(): void {
      socket.terminate();
    },
    ping(data?: string | Buffer): void {
      socket.ping(data);
    },
    onOpen(listener: () => void): void {
      socket.on('open', listener);
    },
    onMessage(
      listener: (data: RawData | string, isBinary: boolean) => void
    ): void {
      socket.on('message', (data: RawData, isBinary: boolean) => {
        listener(data, isBinary);
      });
    },
    onError(listener: (error: Error) => void): void {
      socket.on('error', listener);
    },
    onClose(listener: (code: number, reason: string) => void): void {
      socket.on('close', (code: number, reason: Buffer) => {
        listener(code, reason.toString('utf8'));
      });
    },
    onUnexpectedResponse(
      listener: (
        statusCode: number | undefined,
        statusMessage: string | undefined,
        headers: Record<string, unknown>
      ) => void
    ): void {
      socket.on('unexpected-response', (_req, res) => {
        listener(
          res.statusCode,
          res.statusMessage,
          res.headers as Record<string, unknown>
        );
      });
    },
    removeAllListeners(): void {
      socket.removeAllListeners();
      // When terminating before OPEN or mid-handshake, `ws` can emit an error on `nextTick`.
      // Keep a temporary no-op error listener until `close` prevents an unhandled EventEmitter crash.
      if (socket.readyState !== WebSocket.CLOSED) {
        const swallowLateError = (): void => {
          // Intentionally ignore late transport errors after client teardown.
        };
        socket.on('error', swallowLateError);
        socket.once('close', () => {
          socket.removeListener('error', swallowLateError);
        });
      }
    },
  };
};

/**
 * Type-safe, observable WebSocket client supporting authenticated handshakes, race-free
 * message buffering, FIFO waiter queues, JSON schema validation, and Playwright diagnostics.
 */
export class WebSocketClient implements IWebSocketClient {
  private readonly logger: ILogger;
  private readonly baseUrl: string;
  private readonly authProvider: IAuthProvider | undefined;
  private readonly defaultHeaders: Readonly<Record<string, string>>;
  private readonly timeoutMs: number;
  private readonly maxBufferedMessages: number;
  private readonly transportFactory: WebSocketTransportFactory;
  private readonly testInfo: WebSocketClientOptions['testInfo'];

  private state: WebSocketConnectionState = 'idle';
  private transport: WebSocketTransport | null = null;
  private currentSanitizedUrl: string;
  private sequenceCounter = 0;
  private readonly receivedMessages: WebSocketMessageFrame<unknown>[] = [];
  private readonly unconsumedQueue: WebSocketMessageFrame<unknown>[] = [];
  private readonly pendingWaiters: PendingWaiter[] = [];
  private closePromise: Promise<void> | null = null;
  private closeResolver: (() => void) | null = null;
  private abortConnecting: ((error: FeatureBugError) => void) | null = null;

  /**
   * Constructs a managed {@link WebSocketClient} instance and validates configuration options.
   *
   * @param options - Logger, base URL, timeout, auth provider, buffering, transport, and `TestInfo` settings.
   * @throws {ScriptError} With code {@link ScriptErrorCode.CONFIG_INVALID} when `logger`,
   *   `baseUrl`, `timeoutMs`, `maxBufferedMessages`, or `defaultHeaders` is invalid.
   */
  constructor(options: WebSocketClientOptions) {
    if (options === null || typeof options !== 'object' || !options.logger) {
      throw new ScriptError(
        'WebSocketClient requires an options object with a valid logger.',
        {
          code: ScriptErrorCode.CONFIG_INVALID,
          context: { component: 'WebSocketClient' },
        }
      );
    }

    let cachedRuntimeConfig: RuntimeConfig | undefined = options.config;
    const resolveRuntimeConfig = (): RuntimeConfig => {
      if (cachedRuntimeConfig === undefined) {
        cachedRuntimeConfig = getConfig();
      }
      return cachedRuntimeConfig;
    };

    const rawBaseUrl =
      options.baseUrl !== undefined
        ? options.baseUrl
        : resolveRuntimeConfig().wsBaseUrl;
    this.baseUrl = validateWebSocketUrl(
      rawBaseUrl,
      ScriptErrorCode.CONFIG_INVALID,
      'baseUrl'
    );
    this.currentSanitizedUrl = sanitizeUrl(this.baseUrl);

    const resolvedTimeoutMs =
      options.timeoutMs !== undefined
        ? options.timeoutMs
        : resolveRuntimeConfig().timeouts.wsMs;
    if (
      typeof resolvedTimeoutMs !== 'number' ||
      !Number.isFinite(resolvedTimeoutMs) ||
      resolvedTimeoutMs <= 0
    ) {
      throw new ScriptError(
        `Invalid WebSocket timeoutMs (${String(resolvedTimeoutMs)}): expected a finite number > 0.`,
        {
          code: ScriptErrorCode.CONFIG_INVALID,
          context: { timeoutMs: resolvedTimeoutMs },
        }
      );
    }
    this.timeoutMs = resolvedTimeoutMs;

    const resolvedMaxBuffered =
      options.maxBufferedMessages ?? DEFAULT_MAX_BUFFERED_MESSAGES;
    if (
      typeof resolvedMaxBuffered !== 'number' ||
      !Number.isInteger(resolvedMaxBuffered) ||
      resolvedMaxBuffered < 1
    ) {
      throw new ScriptError(
        `Invalid WebSocket maxBufferedMessages (${String(resolvedMaxBuffered)}): expected an integer >= 1.`,
        {
          code: ScriptErrorCode.CONFIG_INVALID,
          context: { maxBufferedMessages: resolvedMaxBuffered },
        }
      );
    }
    this.maxBufferedMessages = resolvedMaxBuffered;

    this.defaultHeaders = Object.freeze(
      normalizeHeaderRecord(
        options.defaultHeaders,
        'defaultHeaders',
        ScriptErrorCode.CONFIG_INVALID
      )
    );
    this.logger = options.logger.child('WS');
    this.authProvider = options.authProvider;
    this.transportFactory = options.transportFactory ?? createDefaultTransport;
    this.testInfo = options.testInfo;
  }

  /**
   * Opens a WebSocket connection against a relative path or full `ws:`/`wss:` URL.
   *
   * @param pathOrUrl - Optional relative path (joined with `baseUrl`) or absolute `ws:`/`wss:` URL.
   * @param options - Optional subprotocols, handshake headers, timeout, auth bypass, and `ws` options.
   * @throws {ScriptError} With code {@link ScriptErrorCode.FRAMEWORK_MISCONFIGURATION} when already open/connecting/closing.
   * @throws {ScriptError} With code {@link ScriptErrorCode.INVALID_TEST_DATA} when URL, timeout, or headers are invalid.
   * @throws {FeatureBugError} With code {@link FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR} on handshake timeout, unexpected HTTP response, or socket failure.
   */
  async connect(
    pathOrUrl?: string,
    options?: WebSocketConnectOptions
  ): Promise<void> {
    if (
      this.state === 'open' ||
      this.state === 'connecting' ||
      this.state === 'closing'
    ) {
      const stateError = new ScriptError(
        `Cannot connect WebSocket while client is in "${this.state}" state.`,
        {
          code: ScriptErrorCode.FRAMEWORK_MISCONFIGURATION,
          context: { url: this.currentSanitizedUrl, state: this.state },
        }
      );
      return this.handleOperationFailure(stateError, this.currentSanitizedUrl);
    }

    let resolvedUrl: string;
    let sanitizedUrl = this.currentSanitizedUrl;
    try {
      resolvedUrl = resolveWebSocketUrl(this.baseUrl, pathOrUrl);
      sanitizedUrl = sanitizeUrl(resolvedUrl);

      const connectTimeoutMs = options?.timeoutMs ?? this.timeoutMs;
      if (
        typeof connectTimeoutMs !== 'number' ||
        !Number.isFinite(connectTimeoutMs) ||
        connectTimeoutMs <= 0
      ) {
        throw new ScriptError(
          `Invalid WebSocket connect timeoutMs (${String(connectTimeoutMs)}): expected a finite number > 0.`,
          {
            code: ScriptErrorCode.INVALID_TEST_DATA,
            context: { url: sanitizedUrl, timeoutMs: connectTimeoutMs },
          }
        );
      }

      const overrideHeaders = normalizeHeaderRecord(
        options?.headers,
        'connect headers',
        ScriptErrorCode.INVALID_TEST_DATA
      );

      this.state = 'connecting';
      this.currentSanitizedUrl = sanitizedUrl;
      this.sequenceCounter = 0;
      this.receivedMessages.length = 0;
      this.unconsumedQueue.length = 0;

      const authHeaders =
        this.authProvider !== undefined && options?.skipAuth !== true
          ? normalizeHeaderRecord(
              await this.authProvider.getAuthHeaders(),
              'auth headers',
              ScriptErrorCode.INVALID_TEST_DATA
            )
          : undefined;

      if (this.state !== 'connecting') {
        throw new FeatureBugError(
          `WebSocket connection to "${sanitizedUrl}" was closed before handshake started.`,
          {
            code: FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR,
            context: { url: sanitizedUrl, state: this.state },
          }
        );
      }

      const mergedHeaders = mergeHeadersCaseInsensitively(
        this.defaultHeaders,
        authHeaders,
        overrideHeaders
      );

      const protocols: string | string[] | undefined =
        options?.protocols === undefined
          ? undefined
          : typeof options.protocols === 'string'
            ? options.protocols
            : [...options.protocols];

      const {
        headers: _ignoredHeaders,
        handshakeTimeout: _ignoredTimeout,
        ...safeWsOptions
      } = (options?.wsOptions ?? {}) as ClientOptions;

      const clientOptions: ClientOptions = {
        ...safeWsOptions,
        handshakeTimeout: connectTimeoutMs,
        ...(Object.keys(mergedHeaders).length > 0
          ? { headers: mergedHeaders }
          : {}),
      };

      const startTimeMs = Date.now();
      this.logger.debug(`Initiating WebSocket connection to "${sanitizedUrl}".`, {
        metadata: {
          url: sanitizedUrl,
          timeoutMs: connectTimeoutMs,
          protocols,
          headerNames: Object.keys(mergedHeaders),
        },
      });

      await this.establishTransportConnection(
        resolvedUrl,
        sanitizedUrl,
        protocols,
        clientOptions,
        connectTimeoutMs
      );

      const durationMs = Date.now() - startTimeMs;
      this.logger.info(`WebSocket connected to "${sanitizedUrl}".`, {
        durationMs,
        metadata: { url: sanitizedUrl, state: this.state },
      });
    } catch (error: unknown) {
      if (this.state === 'connecting') {
        this.state = 'closed';
      }
      return this.handleOperationFailure(error, sanitizedUrl);
    }
  }

  /**
   * Sends a raw text or binary payload over the active WebSocket connection.
   *
   * @param data - String or `Buffer` message payload.
   * @throws {ScriptError} With code {@link ScriptErrorCode.ACTION_EXECUTION_FAILED} when not connected.
   * @throws {ScriptError} With code {@link ScriptErrorCode.INVALID_TEST_DATA} when `data` is not a string or `Buffer`.
   * @throws {FeatureBugError} With code {@link FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR} if sending fails.
   */
  async send(data: string | Buffer): Promise<void> {
    try {
      const transport = this.requireOpenTransport('send');

      if (typeof data !== 'string' && !Buffer.isBuffer(data)) {
        throw new ScriptError(
          'WebSocket send payload must be a string or Buffer.',
          {
            code: ScriptErrorCode.INVALID_TEST_DATA,
            context: {
              url: this.currentSanitizedUrl,
              receivedType: typeof data,
            },
          }
        );
      }

      const isBinary = Buffer.isBuffer(data);
      const byteLength = isBinary
        ? data.byteLength
        : Buffer.byteLength(data, 'utf8');

      await new Promise<void>((resolve, reject) => {
        try {
          transport.send(data, (error?: Error) => {
            if (error !== undefined && error !== null) {
              reject(
                new FeatureBugError(
                  `Failed to send WebSocket message to "${this.currentSanitizedUrl}": ${getErrorMessage(error)}`,
                  {
                    code: FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR,
                    cause: error,
                    context: {
                      url: this.currentSanitizedUrl,
                      state: this.state,
                    },
                  }
                )
              );
              return;
            }
            resolve();
          });
        } catch (error: unknown) {
          reject(
            new FeatureBugError(
              `WebSocket transport threw during send to "${this.currentSanitizedUrl}": ${getErrorMessage(error)}`,
              {
                code: FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR,
                cause: error,
                context: {
                  url: this.currentSanitizedUrl,
                  state: this.state,
                },
              }
            )
          );
        }
      });

      this.logger.debug('Sent WebSocket message.', {
        metadata: {
          url: this.currentSanitizedUrl,
          isBinary,
          bytes: byteLength,
          ...(typeof data === 'string'
            ? { payloadPreview: buildPayloadPreview(data) }
            : {}),
        },
      });
    } catch (error: unknown) {
      return this.handleOperationFailure(error);
    }
  }

  /**
   * Serializes a payload to JSON and sends it as a text WebSocket message.
   *
   * @param payload - JSON-serializable payload value.
   * @throws {ScriptError} With code {@link ScriptErrorCode.ACTION_EXECUTION_FAILED} when not connected.
   * @throws {ScriptError} With code {@link ScriptErrorCode.INVALID_TEST_DATA} when `payload` is `undefined` or unserializable.
   * @throws {FeatureBugError} With code {@link FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR} if sending fails.
   */
  async sendJson(payload: unknown): Promise<void> {
    try {
      this.requireOpenTransport('sendJson');

      let serialized: string | undefined;
      try {
        serialized = JSON.stringify(payload);
      } catch (error: unknown) {
        throw new ScriptError(
          `Cannot serialize WebSocket JSON payload: ${getErrorMessage(error)}`,
          {
            code: ScriptErrorCode.INVALID_TEST_DATA,
            cause: error,
            context: {
              url: this.currentSanitizedUrl,
              state: this.state,
            },
          }
        );
      }

      if (serialized === undefined) {
        throw new ScriptError(
          'Cannot send WebSocket JSON payload: value serialized to undefined.',
          {
            code: ScriptErrorCode.INVALID_TEST_DATA,
            context: {
              url: this.currentSanitizedUrl,
              state: this.state,
            },
          }
        );
      }

      await this.send(serialized);
    } catch (error: unknown) {
      return this.handleOperationFailure(error);
    }
  }

  /**
   * Sends a WebSocket ping frame over the active connection.
   *
   * @param data - Optional ping payload.
   * @throws {ScriptError} With code {@link ScriptErrorCode.ACTION_EXECUTION_FAILED} when not connected.
   * @throws {ScriptError} With code {@link ScriptErrorCode.INVALID_TEST_DATA} when `data` is not a string, `Buffer`, or `undefined`.
   * @throws {FeatureBugError} With code {@link FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR} if sending ping fails.
   */
  async ping(data?: string | Buffer): Promise<void> {
    try {
      const transport = this.requireOpenTransport('ping');

      if (
        data !== undefined &&
        typeof data !== 'string' &&
        !Buffer.isBuffer(data)
      ) {
        throw new ScriptError(
          'WebSocket ping payload must be a string or Buffer when provided.',
          {
            code: ScriptErrorCode.INVALID_TEST_DATA,
            context: {
              url: this.currentSanitizedUrl,
              receivedType: typeof data,
            },
          }
        );
      }

      try {
        transport.ping(data);
      } catch (error: unknown) {
        throw new FeatureBugError(
          `Failed to send WebSocket ping frame to "${this.currentSanitizedUrl}": ${getErrorMessage(error)}`,
          {
            code: FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR,
            cause: error,
            context: {
              url: this.currentSanitizedUrl,
              state: this.state,
            },
          }
        );
      }

      this.logger.debug('Sent WebSocket ping frame.', {
        metadata: {
          url: this.currentSanitizedUrl,
          hasPayload: data !== undefined,
        },
      });
    } catch (error: unknown) {
      return this.handleOperationFailure(error);
    }
  }

  /**
   * Waits for an inbound (or buffered) message matching an optional predicate and/or schema validator.
   *
   * @typeParam T - Expected payload type inside the matched {@link WebSocketMessageFrame}.
   * @param predicateOrOptions - Either a predicate callback or full {@link WebSocketWaitOptions}.
   * @returns Promise resolving to the matched and validated {@link WebSocketMessageFrame}.
   * @throws {ScriptError} With code {@link ScriptErrorCode.INVALID_TEST_DATA} when wait options are invalid.
   * @throws {ScriptError} With code {@link ScriptErrorCode.DATA_VALIDATION_FAILED} when validator throws or returns an invalid shape.
   * @throws {FeatureBugError} With code {@link FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR} when socket is disconnected or wait times out.
   * @throws {FeatureBugError} With code {@link FeatureBugCode.WEBSOCKET_UNEXPECTED_PAYLOAD} when JSON parsing or schema validation fails.
   */
  async waitForMessage<T = unknown>(
    predicateOrOptions?: WebSocketMessagePredicate | WebSocketWaitOptions<T>
  ): Promise<WebSocketMessageFrame<T>> {
    try {
      const options = this.normalizeWaitOptions(predicateOrOptions);
      const waitTimeoutMs = options.timeoutMs ?? this.timeoutMs;

      if (
        typeof waitTimeoutMs !== 'number' ||
        !Number.isFinite(waitTimeoutMs) ||
        waitTimeoutMs <= 0
      ) {
        throw new ScriptError(
          `Invalid WebSocket wait timeoutMs (${String(waitTimeoutMs)}): expected a finite number > 0.`,
          {
            code: ScriptErrorCode.INVALID_TEST_DATA,
            context: {
              url: this.currentSanitizedUrl,
              timeoutMs: waitTimeoutMs,
            },
          }
        );
      }

      if (
        options.predicate !== undefined &&
        typeof options.predicate !== 'function'
      ) {
        throw new ScriptError(
          'WebSocket waitForMessage predicate must be a function when provided.',
          {
            code: ScriptErrorCode.INVALID_TEST_DATA,
            context: { url: this.currentSanitizedUrl },
          }
        );
      }

      const startTimeMs = Date.now();
      const bufferedMatch = this.consumeMatchingBufferedFrame(options.predicate);
      if (bufferedMatch !== undefined) {
        const validated = validateWebSocketFrame(
          bufferedMatch,
          options,
          this.currentSanitizedUrl
        );
        this.logger.debug(
          `Matched buffered WebSocket message frame #${validated.sequence}.`,
          {
            durationMs: Date.now() - startTimeMs,
            metadata: {
              url: this.currentSanitizedUrl,
              sequence: validated.sequence,
              description: options.description,
            },
          }
        );
        return validated;
      }

      if (
        this.state === 'idle' ||
        this.state === 'closing' ||
        this.state === 'closed'
      ) {
        throw new FeatureBugError(
          `Cannot wait for WebSocket message while connection is "${this.state}".`,
          {
            code: FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR,
            context: {
              url: this.currentSanitizedUrl,
              state: this.state,
              ...(options.description !== undefined
                ? { description: options.description }
                : {}),
            },
          }
        );
      }

      const matchedFrame = await this.enqueueWaiter(
        options.predicate,
        waitTimeoutMs,
        options.description
      );
      const validated = validateWebSocketFrame(
        matchedFrame,
        options,
        this.currentSanitizedUrl
      );

      this.logger.debug(
        `Received matching WebSocket message frame #${validated.sequence}.`,
        {
          durationMs: Date.now() - startTimeMs,
          metadata: {
            url: this.currentSanitizedUrl,
            sequence: validated.sequence,
            description: options.description,
          },
        }
      );

      return validated;
    } catch (error: unknown) {
      return this.handleOperationFailure(error);
    }
  }

  /**
   * Returns a defensive read-only snapshot of buffered inbound message frames received on the current connection.
   *
   * @returns Read-only array of {@link WebSocketMessageFrame} records.
   */
  getReceivedMessages(): readonly WebSocketMessageFrame<unknown>[] {
    return [...this.receivedMessages];
  }

  /**
   * Clears all buffered inbound message frames retained by the client.
   */
  clearMessages(): void {
    this.receivedMessages.length = 0;
    this.unconsumedQueue.length = 0;
  }

  /**
   * Gracefully closes the WebSocket connection, or resolves immediately if already idle or closed.
   *
   * @param code - Optional WebSocket close code (defaults to `1000`).
   * @param reason - Optional close reason string (defaults to `'Normal closure'`).
   */
  async close(
    code: number = DEFAULT_CLOSE_CODE,
    reason: string = DEFAULT_CLOSE_REASON
  ): Promise<void> {
    if (this.state === 'idle' || this.state === 'closed') {
      return;
    }

    if (this.state === 'closing' && this.closePromise !== null) {
      return this.closePromise;
    }

    const previousState = this.state;
    const transport = this.transport;
    this.state = 'closing';

    const closingError = new FeatureBugError(
      `WebSocket connection to "${this.currentSanitizedUrl}" closed before expected message arrived.`,
      {
        code: FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR,
        context: {
          url: this.currentSanitizedUrl,
          state: this.state,
          code,
          reason: maskStringSecrets(reason),
        },
      }
    );
    this.rejectAllWaiters(closingError);

    if (previousState === 'connecting') {
      this.abortConnecting?.(closingError);
    }

    if (transport === null || transport.readyState === WS_CLOSED_READY_STATE) {
      this.teardownTransport(transport);
      this.state = 'closed';
      this.closePromise = null;
      this.closeResolver = null;
      return;
    }

    const closeWaitMs = Math.min(this.timeoutMs, MAX_CLOSE_WAIT_MS);
    const pendingClose = new Promise<void>((resolve) => {
      let settled = false;
      let closeTimer: ReturnType<typeof setTimeout> | undefined;

      const finalizeClose = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (closeTimer !== undefined) {
          clearTimeout(closeTimer);
          closeTimer = undefined;
        }
        this.closeResolver = null;
        this.teardownTransport(transport);
        this.state = 'closed';
        this.closePromise = null;
        this.logger.info(`WebSocket closed "${this.currentSanitizedUrl}".`, {
          metadata: {
            url: this.currentSanitizedUrl,
            code,
            reason: maskStringSecrets(reason),
          },
        });
        resolve();
      };

      this.closeResolver = finalizeClose;

      closeTimer = setTimeout(() => {
        if (settled) {
          return;
        }
        this.logger.warn(
          `WebSocket close handshake timed out after ${closeWaitMs}ms; terminating connection.`,
          {
            metadata: {
              url: this.currentSanitizedUrl,
              code,
              timeoutMs: closeWaitMs,
            },
          }
        );
        safeTerminateTransport(transport);
        finalizeClose();
      }, closeWaitMs);

      try {
        if (previousState === 'connecting') {
          safeTerminateTransport(transport);
        } else {
          transport.close(code, reason);
        }
      } catch {
        safeTerminateTransport(transport);
        finalizeClose();
      }
    });

    if (this.state === 'closing') {
      this.closePromise = pendingClose;
    } else {
      this.closePromise = null;
    }

    await pendingClose;
  }

  /**
   * Checks whether the WebSocket connection is open and its transport reports `OPEN` (`1`).
   *
   * @returns `true` if connected and ready to send/receive frames.
   */
  isConnected(): boolean {
    return (
      this.state === 'open' &&
      this.transport !== null &&
      this.transport.readyState === WS_OPEN_READY_STATE
    );
  }

  /**
   * Returns the current lifecycle state of the WebSocket connection.
   *
   * @returns Current {@link WebSocketConnectionState}.
   */
  getState(): WebSocketConnectionState {
    return this.state;
  }

  private establishTransportConnection(
    resolvedUrl: string,
    sanitizedUrl: string,
    protocols: string | string[] | undefined,
    clientOptions: ClientOptions,
    connectTimeoutMs: number
  ): Promise<void> {
    let transport: WebSocketTransport;
    try {
      transport = this.transportFactory(resolvedUrl, protocols, clientOptions);
    } catch (error: unknown) {
      throw isFrameworkError(error)
        ? error
        : new FeatureBugError(
            `Failed to initialize WebSocket transport for "${sanitizedUrl}": ${getErrorMessage(error)}`,
            {
              code: FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR,
              cause: error,
              context: { url: sanitizedUrl, state: this.state },
            }
          );
    }

    this.transport = transport;

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let handshakeTimer: ReturnType<typeof setTimeout> | undefined;

      const clearHandshakeTimer = (): void => {
        if (handshakeTimer !== undefined) {
          clearTimeout(handshakeTimer);
          handshakeTimer = undefined;
        }
        this.abortConnecting = null;
      };

      const failHandshake = (error: FeatureBugError): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearHandshakeTimer();
        if (this.state !== 'closing') {
          this.state = 'closed';
          this.teardownTransport(transport);
        }
        reject(error);
      };

      this.abortConnecting = failHandshake;

      // Attach inbound message listener immediately so early frames upon upgrade are never missed.
      transport.onMessage((data: RawData | string, isBinary: boolean) => {
        if (this.transport === transport) {
          this.handleIncomingFrame(data, isBinary);
        }
      });

      transport.onUnexpectedResponse((statusCode, statusMessage, headers) => {
        const sanitizedHeaders = sanitizeRecord(headers);
        if (!settled) {
          const protocolError = new FeatureBugError(
            `WebSocket handshake rejected with HTTP ${statusCode ?? 'unknown'}${statusMessage ? ` ${maskStringSecrets(statusMessage)}` : ''} for "${sanitizedUrl}".`,
            {
              code: FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR,
              context: {
                url: sanitizedUrl,
                statusCode,
                state: 'closed',
              },
              details: {
                url: sanitizedUrl,
                statusCode,
                ...(statusMessage !== undefined
                  ? { statusMessage: maskStringSecrets(statusMessage) }
                  : {}),
                headers: sanitizedHeaders,
              },
            }
          );
          safeTerminateTransport(transport);
          failHandshake(protocolError);
        }
      });

      transport.onError((error: Error) => {
        const maskedMessage = getErrorMessage(error);
        if (!settled) {
          failHandshake(
            new FeatureBugError(
              `WebSocket connection error for "${sanitizedUrl}": ${maskedMessage}`,
              {
                code: FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR,
                cause: error,
                context: { url: sanitizedUrl, state: 'closed' },
              }
            )
          );
          return;
        }

        if (this.transport !== transport) {
          return;
        }

        this.logger.error(
          `WebSocket transport error on "${sanitizedUrl}": ${maskedMessage}`,
          {
            metadata: { url: sanitizedUrl, state: this.state },
          }
        );

        if (this.state !== 'closing') {
          this.rejectAllWaiters(
            new FeatureBugError(
              `WebSocket transport error on "${sanitizedUrl}": ${maskedMessage}`,
              {
                code: FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR,
                cause: error,
                context: { url: sanitizedUrl, state: this.state },
              }
            )
          );
        }
      });

      transport.onClose((code: number, reason: string) => {
        const maskedReason = maskStringSecrets(reason);
        if (!settled) {
          failHandshake(
            new FeatureBugError(
              `WebSocket closed before handshake completed for "${sanitizedUrl}" (code=${code}, reason="${maskedReason}").`,
              {
                code: FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR,
                context: { url: sanitizedUrl, code, state: 'closed' },
                details: {
                  url: sanitizedUrl,
                  code,
                  reason: maskedReason,
                },
              }
            )
          );
          this.closeResolver?.();
          return;
        }

        if (this.transport !== transport) {
          return;
        }

        if (this.state === 'closing') {
          this.closeResolver?.();
          return;
        }

        this.state = 'closed';
        this.teardownTransport(transport);

        const closeLogMessage = `WebSocket connection closed unexpectedly for "${sanitizedUrl}" (code=${code}, reason="${maskedReason}").`;
        if (code === DEFAULT_CLOSE_CODE) {
          this.logger.info(closeLogMessage, {
            metadata: { url: sanitizedUrl, code, reason: maskedReason },
          });
        } else {
          this.logger.warn(closeLogMessage, {
            metadata: { url: sanitizedUrl, code, reason: maskedReason },
          });
        }

        this.rejectAllWaiters(
          new FeatureBugError(closeLogMessage, {
            code: FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR,
            context: { url: sanitizedUrl, code, state: this.state },
            details: {
              url: sanitizedUrl,
              code,
              reason: maskedReason,
            },
          })
        );
      });

      handshakeTimer = setTimeout(() => {
        if (settled) {
          return;
        }
        safeTerminateTransport(transport);
        failHandshake(
          new FeatureBugError(
            `WebSocket handshake timed out after ${connectTimeoutMs}ms for "${sanitizedUrl}".`,
            {
              code: FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR,
              context: {
                url: sanitizedUrl,
                timeoutMs: connectTimeoutMs,
                state: 'closed',
              },
            }
          )
        );
      }, connectTimeoutMs);

      transport.onOpen(() => {
        if (settled) {
          return;
        }
        settled = true;
        clearHandshakeTimer();
        this.state = 'open';
        resolve();
      });
    });
  }

  private handleIncomingFrame(data: RawData | string, isBinary: boolean): void {
    const rawText = decodeRawData(data);
    const parsedData = tryParseJsonOrRaw(rawText);
    this.sequenceCounter += 1;

    const frame: WebSocketMessageFrame<unknown> = Object.freeze({
      data: parsedData,
      rawText,
      isBinary,
      receivedAt: new Date().toISOString(),
      sequence: this.sequenceCounter,
    });

    appendBoundedFrame(this.receivedMessages, frame, this.maxBufferedMessages);

    this.logger.debug(`Received WebSocket message frame #${frame.sequence}.`, {
      metadata: {
        url: this.currentSanitizedUrl,
        sequence: frame.sequence,
        isBinary,
        bytes: Buffer.byteLength(rawText, 'utf8'),
        payloadPreview: buildPayloadPreview(rawText),
      },
    });

    for (let i = 0; i < this.pendingWaiters.length; i += 1) {
      const waiter = this.pendingWaiters[i];
      if (waiter === undefined) {
        continue;
      }

      if (waiter.predicate === undefined) {
        this.pendingWaiters.splice(i, 1);
        waiter.cleanup();
        waiter.resolve(frame);
        return;
      }

      let matched = false;
      try {
        matched = this.evaluatePredicate(waiter.predicate, frame);
      } catch (error: unknown) {
        this.pendingWaiters.splice(i, 1);
        i -= 1;
        waiter.cleanup();
        waiter.reject(error);
        continue;
      }

      if (matched) {
        this.pendingWaiters.splice(i, 1);
        waiter.cleanup();
        waiter.resolve(frame);
        return;
      }
    }

    appendBoundedFrame(this.unconsumedQueue, frame, this.maxBufferedMessages);
  }

  private consumeMatchingBufferedFrame(
    predicate: WebSocketMessagePredicate | undefined
  ): WebSocketMessageFrame<unknown> | undefined {
    for (let i = 0; i < this.unconsumedQueue.length; i += 1) {
      const candidate = this.unconsumedQueue[i];
      if (candidate === undefined) {
        continue;
      }

      if (predicate === undefined) {
        this.unconsumedQueue.splice(i, 1);
        return candidate;
      }

      if (this.evaluatePredicate(predicate, candidate)) {
        this.unconsumedQueue.splice(i, 1);
        return candidate;
      }
    }

    return undefined;
  }

  private evaluatePredicate(
    predicate: WebSocketMessagePredicate,
    frame: WebSocketMessageFrame<unknown>
  ): boolean {
    try {
      return predicate(frame.data, frame);
    } catch (error: unknown) {
      throw new ScriptError(
        `WebSocket message predicate threw an error: ${getErrorMessage(error)}`,
        {
          code: ScriptErrorCode.ACTION_EXECUTION_FAILED,
          cause: error,
          context: {
            url: this.currentSanitizedUrl,
            frameSequence: frame.sequence,
          },
        }
      );
    }
  }

  private enqueueWaiter(
    predicate: WebSocketMessagePredicate | undefined,
    timeoutMs: number,
    description?: string
  ): Promise<WebSocketMessageFrame<unknown>> {
    return new Promise<WebSocketMessageFrame<unknown>>((resolve, reject) => {
      let waiterTimer: ReturnType<typeof setTimeout> | undefined;

      const waiter: PendingWaiter = {
        predicate,
        resolve,
        reject,
        cleanup: () => {
          if (waiterTimer !== undefined) {
            clearTimeout(waiterTimer);
            waiterTimer = undefined;
          }
        },
      };

      waiterTimer = setTimeout(() => {
        const index = this.pendingWaiters.indexOf(waiter);
        if (index !== -1) {
          this.pendingWaiters.splice(index, 1);
        }
        waiter.cleanup();

        const descriptionSuffix =
          description !== undefined && description.trim() !== ''
            ? ` (${description.trim()})`
            : '';

        reject(
          new FeatureBugError(
            `Timed out after ${timeoutMs}ms waiting for WebSocket message${descriptionSuffix} from "${this.currentSanitizedUrl}".`,
            {
              code: FeatureBugCode.WEBSOCKET_PROTOCOL_ERROR,
              context: {
                url: this.currentSanitizedUrl,
                timeoutMs,
                state: this.state,
                ...(description !== undefined ? { description } : {}),
              },
              details: {
                timeoutMs,
                bufferedCount: this.unconsumedQueue.length,
                ...(description !== undefined ? { description } : {}),
              },
            }
          )
        );
      }, timeoutMs);

      this.pendingWaiters.push(waiter);
    });
  }

  private rejectAllWaiters(error: FeatureBugError): void {
    if (this.pendingWaiters.length === 0) {
      return;
    }

    const waiters = this.pendingWaiters.splice(0, this.pendingWaiters.length);
    for (const waiter of waiters) {
      waiter.cleanup();
      waiter.reject(error);
    }
  }

  private normalizeWaitOptions<T>(
    predicateOrOptions?: WebSocketMessagePredicate | WebSocketWaitOptions<T>
  ): WebSocketWaitOptions<T> {
    if (predicateOrOptions === undefined) {
      return {};
    }

    if (typeof predicateOrOptions === 'function') {
      return { predicate: predicateOrOptions };
    }

    if (
      predicateOrOptions === null ||
      typeof predicateOrOptions !== 'object' ||
      Array.isArray(predicateOrOptions)
    ) {
      throw new ScriptError(
        'WebSocket waitForMessage expects a predicate function or options object.',
        {
          code: ScriptErrorCode.INVALID_TEST_DATA,
          context: { url: this.currentSanitizedUrl },
        }
      );
    }

    return predicateOrOptions;
  }

  private requireOpenTransport(operation: string): WebSocketTransport {
    if (!this.isConnected() || this.transport === null) {
      throw new ScriptError(
        `Cannot execute WebSocket "${operation}": connection is not open (state="${this.state}").`,
        {
          code: ScriptErrorCode.ACTION_EXECUTION_FAILED,
          context: {
            url: this.currentSanitizedUrl,
            operation,
            state: this.state,
            readyState: this.transport?.readyState,
          },
        }
      );
    }

    return this.transport;
  }

  private teardownTransport(transport: WebSocketTransport | null): void {
    if (transport !== null) {
      try {
        transport.removeAllListeners();
      } catch {
        // Ignore cleanup errors on disposed transports.
      }
      if (this.transport === transport) {
        this.transport = null;
      }
    }
  }

  private async handleOperationFailure(
    error: unknown,
    sanitizedUrl?: string
  ): Promise<never> {
    const effectiveUrl = sanitizedUrl ?? this.currentSanitizedUrl;
    const classifiedError = isFrameworkError(error)
      ? error
      : new ScriptError(getErrorMessage(error), {
          code: ScriptErrorCode.ACTION_EXECUTION_FAILED,
          cause: error,
          context: {
            url: effectiveUrl,
            state: this.state,
          },
        });

    this.logger.error(classifiedError.message, {
      metadata: {
        code: classifiedError.code,
        category: classifiedError.category,
        url: effectiveUrl,
        state: this.state,
      },
    });

    if (this.testInfo !== undefined) {
      await attachErrorClassification(classifiedError, this.testInfo, {
        extraContext: {
          url: effectiveUrl,
          state: this.state,
        },
      });
    }

    throw classifiedError;
  }
}

/**
 * Factory function creating a configured {@link WebSocketClient} instance.
 *
 * @param options - WebSocket client configuration options.
 * @returns Newly constructed {@link WebSocketClient}.
 * @throws {ScriptError} With code {@link ScriptErrorCode.CONFIG_INVALID} when constructor options are invalid.
 */
export function createWebSocketClient(
  options: WebSocketClientOptions
): WebSocketClient {
  return new WebSocketClient(options);
}
