/**
 * Sample WebSocket suite against the `/ws` endpoint.
 *
 * Pattern to copy:
 *  1. `await ws.connect('/ws')` resolves against WS_BASE_URL (or pass a full `ws://` URL).
 *  2. `ws.sendJson(...)` to send, `ws.waitForMessage({ predicate, validator })` to receive.
 *     Messages that arrive before you start waiting are buffered, so there are no race conditions.
 *  3. No manual `close()` needed: the fixture closes every client during teardown.
 *     Need two clients? Use `createWs()`.
 */
import { expect, test } from '@fixtures/test';
import { isPlainObject } from '@utils/index';

/** Messages emitted by the demo server. */
type ServerMessage =
  | { type: 'welcome'; clientId: string }
  | { type: 'pong'; timestamp: number }
  | { type: 'echo'; payload: unknown }
  | { type: 'subscribed'; channel: string }
  | { type: 'tick'; channel: string; seq: number; value: number }
  | { type: 'error'; message: string };

/** Builds a predicate that matches messages of a given `type` (and optional extra fields). */
function ofType<T extends ServerMessage['type']>(
  type: T,
  extra: Readonly<Record<string, unknown>> = {}
) {
  return (data: unknown): boolean =>
    isPlainObject(data) &&
    data.type === type &&
    Object.entries(extra).every(([key, value]) => data[key] === value);
}

/** Type guard for the `tick` message, used as a contract validator. */
function isTick(data: unknown): data is Extract<ServerMessage, { type: 'tick' }> {
  return (
    isPlainObject(data) &&
    data.type === 'tick' &&
    typeof data.channel === 'string' &&
    typeof data.seq === 'number' &&
    typeof data.value === 'number'
  );
}

test.describe('Realtime WebSocket', { tag: '@ws' }, () => {
  test.beforeEach(async ({ ws }) => {
    await ws.connect('/ws');
  });

  test('greets the client on connect', async ({ ws }) => {
    const frame = await ws.waitForMessage<Extract<ServerMessage, { type: 'welcome' }>>({
      predicate: ofType('welcome'),
      description: 'welcome message',
    });

    expect(ws.isConnected()).toBe(true);
    expect(frame.data.clientId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('responds to ping with pong', async ({ ws }) => {
    await ws.sendJson({ type: 'ping' });

    const frame = await ws.waitForMessage<Extract<ServerMessage, { type: 'pong' }>>({
      predicate: ofType('pong'),
    });

    expect(frame.data.timestamp).toBeGreaterThan(0);
  });

  test('echoes the payload back unchanged', async ({ ws }) => {
    const payload = { orderId: 42, items: ['apple', 'pear'], urgent: true };

    await ws.sendJson({ type: 'echo', payload });
    const frame = await ws.waitForMessage<Extract<ServerMessage, { type: 'echo' }>>({
      predicate: ofType('echo'),
    });

    expect(frame.data.payload).toEqual(payload);
  });

  test('streams ordered ticks after subscribing', async ({ ws }) => {
    await ws.sendJson({ type: 'subscribe', channel: 'prices', count: 3 });

    await ws.waitForMessage({ predicate: ofType('subscribed', { channel: 'prices' }) });

    for (const seq of [1, 2, 3]) {
      const tick = await ws.waitForMessage({
        predicate: ofType('tick', { seq }),
        validator: isTick,
        description: `tick #${seq}`,
      });
      expect(tick.data.channel).toBe('prices');
    }
  });

  test('reports an error for malformed messages', async ({ ws }) => {
    await ws.send('this is not json');

    const frame = await ws.waitForMessage<Extract<ServerMessage, { type: 'error' }>>({
      predicate: ofType('error'),
    });

    expect(frame.data.message).toContain('valid JSON');
  });

  test('isolates independent clients', async ({ ws, createWs }) => {
    const second = createWs();
    await second.connect('/ws');

    const [first, other] = await Promise.all([
      ws.waitForMessage<Extract<ServerMessage, { type: 'welcome' }>>({ predicate: ofType('welcome') }),
      second.waitForMessage<Extract<ServerMessage, { type: 'welcome' }>>({ predicate: ofType('welcome') }),
    ]);

    expect(first.data.clientId).not.toBe(other.data.clientId);
  });
});
