import type { TestInfo } from '@playwright/test';
import type { ClientOptions } from 'ws';
import type { RuntimeConfig } from '@config/index';
import type { ILogger } from '@core/logger';
import type { IAuthProvider } from '@utils/auth.types';
import type { DataSchemaValidator } from '@utils/dataLoader';

/**
 * Lifecycle state of a managed WebSocket connection.
 */
export type WebSocketConnectionState =
  | 'idle'
  | 'connecting'
  | 'open'
  | 'closing'
  | 'closed';

/**
 * Normalized inbound WebSocket message frame captured by the client.
 *
 * @typeParam T - Expected decoded payload type of the message frame.
 */
export interface WebSocketMessageFrame<T = unknown> {
  /** Parsed JSON object/primitive when JSON, or raw string/Buffer typed as `T`. */
  readonly data: T;
  /** Raw UTF-8 message string (or base64/decoded text representation for binary frames). */
  readonly rawText: string;
  /** Indicates whether the received WebSocket frame was binary. */
  readonly isBinary: boolean;
  /** ISO-8601 UTC timestamp when the message arrived. */
  readonly receivedAt: string;
  /** 1-based monotonic message sequence counter for the current connection. */
  readonly sequence: number;
}

/**
 * Per-connection overrides passed to {@link IWebSocketClient.connect}.
 */
export interface WebSocketConnectOptions {
  /** WebSocket subprotocols passed to the handshake. */
  readonly protocols?: string | readonly string[];
  /** Additional handshake HTTP headers merged over default and auth headers. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Connection handshake timeout in ms (defaults to `client.timeoutMs`). */
  readonly timeoutMs?: number;
  /** Skips attaching `IAuthProvider` headers when `true`. */
  readonly skipAuth?: boolean;
  /** Optional TLS/ws `ClientOptions` overrides (e.g. `rejectUnauthorized`). */
  readonly wsOptions?: Omit<ClientOptions, 'headers' | 'handshakeTimeout'>;
}

/**
 * Predicate function evaluated against incoming or buffered WebSocket messages.
 *
 * @param data - Parsed payload (or raw text) extracted from the frame.
 * @param frame - Full normalized {@link WebSocketMessageFrame} metadata and payload.
 * @returns `true` if the frame satisfies the wait condition.
 */
export type WebSocketMessagePredicate = (
  data: unknown,
  frame: WebSocketMessageFrame<unknown>
) => boolean;

/**
 * Options controlling message matching, schema validation, parsing, and timeout in {@link IWebSocketClient.waitForMessage}.
 *
 * @typeParam T - Expected validated payload type returned inside the matched frame.
 */
export interface WebSocketWaitOptions<T = unknown> {
  /** Optional predicate filtering incoming/buffered payloads. */
  readonly predicate?: WebSocketMessagePredicate;
  /** Optional schema validator (`TypeGuard<T>` or `DataValidator<T>`). */
  readonly validator?: DataSchemaValidator<T>;
  /** Maximum wait duration in ms (defaults to `client.timeoutMs`). */
  readonly timeoutMs?: number;
  /** Require JSON parsing of matched frame (`true` when `validator` is set; `'auto'` parses JSON when valid). */
  readonly parseJson?: boolean | 'auto';
  /** Human-readable description for logs and failure context. */
  readonly description?: string;
}

/**
 * Thin transport abstraction decoupled from raw `ws.WebSocket` for clean dependency injection and unit testing.
 */
export interface WebSocketTransport {
  /** Current numeric WebSocket ready state (`0` CONNECTING, `1` OPEN, `2` CLOSING, `3` CLOSED). */
  readonly readyState: number;

  /**
   * Sends a text or binary payload over the underlying socket.
   *
   * @param data - Text string or binary `Buffer` payload to transmit.
   * @param callback - Optional completion callback invoked when the frame is flushed or errors.
   */
  send(data: string | Buffer, callback?: (error?: Error) => void): void;

  /**
   * Initiates a graceful WebSocket close handshake.
   *
   * @param code - Optional WebSocket close status code.
   * @param data - Optional human-readable close reason string.
   */
  close(code?: number, data?: string): void;

  /**
   * Forcibly destroys the underlying socket without completing a close handshake.
   */
  terminate(): void;

  /**
   * Sends a WebSocket ping control frame.
   *
   * @param data - Optional ping payload.
   */
  ping(data?: string | Buffer): void;

  /**
   * Registers a listener invoked when the WebSocket handshake completes and the socket opens.
   *
   * @param listener - Callback invoked on open.
   */
  onOpen(listener: () => void): void;

  /**
   * Registers a listener invoked for each inbound WebSocket message frame (`ws.RawData | string`).
   *
   * @param listener - Callback receiving raw payload data and binary flag.
   */
  onMessage(
    listener: (
      data: Buffer | ArrayBuffer | Buffer[] | string,
      isBinary: boolean
    ) => void
  ): void;

  /**
   * Registers a listener invoked when the underlying socket emits an error.
   *
   * @param listener - Callback receiving the transport `Error`.
   */
  onError(listener: (error: Error) => void): void;

  /**
   * Registers a listener invoked when the socket closes.
   *
   * @param listener - Callback receiving the numeric close code and decoded UTF-8 close reason.
   */
  onClose(listener: (code: number, reason: string) => void): void;

  /**
   * Registers a listener invoked when the server rejects the upgrade handshake with a non-101 HTTP response.
   *
   * @param listener - Callback receiving HTTP status code, status message, and response headers.
   */
  onUnexpectedResponse(
    listener: (
      statusCode: number | undefined,
      statusMessage: string | undefined,
      headers: Record<string, unknown>
    ) => void
  ): void;

  /**
   * Removes all registered event listeners from the transport instance.
   */
  removeAllListeners(): void;
}

/**
 * Factory function creating a {@link WebSocketTransport} instance for a resolved WebSocket URL and `ws` options.
 *
 * @param url - Fully resolved `ws:` or `wss:` target URL.
 * @param protocols - Optional subprotocol or list of subprotocols.
 * @param options - Normalized `ws` {@link ClientOptions} for the handshake.
 * @returns Configured {@link WebSocketTransport} instance.
 */
export type WebSocketTransportFactory = (
  url: string,
  protocols: string | string[] | undefined,
  options: ClientOptions
) => WebSocketTransport;

/**
 * Configuration options for constructing a managed WebSocket client instance.
 */
export interface WebSocketClientOptions {
  /** Structured logger used for WebSocket lifecycle, frame, and diagnostic logging. */
  readonly logger: ILogger;
  /** Optional runtime configuration snapshot (defaults to `getConfig()` when needed). */
  readonly config?: RuntimeConfig;
  /** WebSocket base URL override (defaults to `config.wsBaseUrl`). */
  readonly baseUrl?: string;
  /** Optional authentication provider supplying handshake headers. */
  readonly authProvider?: IAuthProvider;
  /** Default HTTP headers included on every WebSocket handshake. */
  readonly defaultHeaders?: Readonly<Record<string, string>>;
  /** Default connect/wait timeout in ms (defaults to `config.timeouts.wsMs`). */
  readonly timeoutMs?: number;
  /** Maximum retained frames in message history/queue (defaults to `1000`). */
  readonly maxBufferedMessages?: number;
  /** Optional transport factory override for testing or custom `ws` construction. */
  readonly transportFactory?: WebSocketTransportFactory;
  /** Optional Playwright `TestInfo` subset used for attaching error diagnostics and logs on failure. */
  readonly testInfo?: Pick<TestInfo, 'annotations' | 'attachments' | 'attach'>;
}

/**
 * Public contract for the framework's type-safe, observable WebSocket client.
 */
export interface IWebSocketClient {
  /**
   * Opens a WebSocket connection against a relative path or full `ws:`/`wss:` URL.
   *
   * @param pathOrUrl - Optional relative path (joined with `baseUrl`) or absolute `ws:`/`wss:` URL.
   * @param options - Optional subprotocols, handshake headers, timeout, auth bypass, and `ws` options.
   */
  connect(pathOrUrl?: string, options?: WebSocketConnectOptions): Promise<void>;

  /**
   * Sends a raw text or binary payload over the active WebSocket connection.
   *
   * @param data - String or `Buffer` message payload.
   */
  send(data: string | Buffer): Promise<void>;

  /**
   * Serializes a payload to JSON and sends it as a text WebSocket message.
   *
   * @param payload - JSON-serializable payload value.
   */
  sendJson(payload: unknown): Promise<void>;

  /**
   * Sends a WebSocket ping frame over the active connection.
   *
   * @param data - Optional ping payload.
   */
  ping(data?: string | Buffer): Promise<void>;

  /**
   * Waits for an inbound (or buffered) message matching an optional predicate and/or schema validator.
   *
   * @typeParam T - Expected payload type inside the matched {@link WebSocketMessageFrame}.
   * @param predicateOrOptions - Either a predicate callback or full {@link WebSocketWaitOptions}.
   * @returns Promise resolving to the matched {@link WebSocketMessageFrame}.
   */
  waitForMessage<T = unknown>(
    predicateOrOptions?: WebSocketMessagePredicate | WebSocketWaitOptions<T>
  ): Promise<WebSocketMessageFrame<T>>;

  /**
   * Returns a read-only snapshot of buffered inbound message frames received so far.
   *
   * @returns Read-only array of {@link WebSocketMessageFrame} records.
   */
  getReceivedMessages(): readonly WebSocketMessageFrame<unknown>[];

  /**
   * Clears all buffered inbound message frames retained by the client.
   */
  clearMessages(): void;

  /**
   * Gracefully closes the WebSocket connection (or resolves immediately if already closed/idle).
   *
   * @param code - Optional WebSocket close code.
   * @param reason - Optional close reason string.
   */
  close(code?: number, reason?: string): Promise<void>;

  /**
   * Checks whether the WebSocket connection is currently in the `'open'` state.
   *
   * @returns `true` if connected and ready to send/receive frames.
   */
  isConnected(): boolean;

  /**
   * Returns the current lifecycle state of the WebSocket connection.
   *
   * @returns Current {@link WebSocketConnectionState}.
   */
  getState(): WebSocketConnectionState;
}
