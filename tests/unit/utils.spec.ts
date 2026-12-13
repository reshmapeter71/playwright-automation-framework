/**
 * Unit tests: sanitization, helpers, env parsing, API status validation and cleanup registry.
 */
import { expect, test } from '@playwright/test';
import { parseBoolean, parsePositiveInt, parseUrl, resolveWorkerCount } from '@config/index';
import { assertExpectedStatus, isStatusExpected } from '@core/api';
import { FeatureBugError, FeatureBugCode } from '@core/errors';
import { CleanupRegistry } from '@fixtures/index';
import {
  REDACTED_VALUE,
  isSensitiveKey,
  joinUrl,
  maskSensitiveData,
  retryWithBackoff,
  sanitizeUrl,
} from '@utils/index';

test.describe('Sanitization', { tag: '@unit' }, () => {
  test('detects sensitive keys', () => {
    expect(isSensitiveKey('password')).toBe(true);
    expect(isSensitiveKey('accessToken')).toBe(true);
    expect(isSensitiveKey('username')).toBe(false);
  });

  test('masks nested sensitive values without mutating input', () => {
    const input = { user: 'qa', auth: { password: 'p@ss', apiToken: 't0k' }, list: [{ secret: 's' }] };

    const masked = maskSensitiveData(input) as typeof input;

    expect(masked.user).toBe('qa');
    expect(masked.auth.password).toBe(REDACTED_VALUE);
    expect(masked.auth.apiToken).toBe(REDACTED_VALUE);
    expect(input.auth.password).toBe('p@ss');
  });

  test('strips credentials and sensitive query params from URLs', () => {
    const sanitized = sanitizeUrl('https://user:pw@example.com/path?token=abc&page=2');

    expect(sanitized).not.toContain('pw@');
    expect(sanitized).not.toContain('abc');
    expect(sanitized).toContain('page=2');
  });
});

test.describe('Helpers', { tag: '@unit' }, () => {
  test('joinUrl normalizes slashes and keeps base paths', () => {
    expect(joinUrl('http://host/api/', '/users')).toBe('http://host/api/users');
    expect(joinUrl('http://host/api', 'users?role=admin')).toBe('http://host/api/users?role=admin');
    expect(joinUrl('http://host', '')).toBe('http://host');
  });

  test('retryWithBackoff retries until success', async () => {
    let attempts = 0;

    const result = await retryWithBackoff(
      async () => {
        attempts += 1;
        if (attempts < 3) throw new Error('flaky');
        return 'ok';
      },
      { maxAttempts: 3, initialDelayMs: 1 }
    );

    expect(result).toBe('ok');
    expect(attempts).toBe(3);
  });

  test('retryWithBackoff stops when shouldRetry returns false', async () => {
    let attempts = 0;

    await expect(
      retryWithBackoff(
        async () => {
          attempts += 1;
          throw new Error('fatal');
        },
        { maxAttempts: 5, initialDelayMs: 1, shouldRetry: () => false }
      )
    ).rejects.toThrow('fatal');
    expect(attempts).toBe(1);
  });
});

test.describe('Environment parsing', { tag: '@unit' }, () => {
  test('parseBoolean accepts common spellings and rejects junk', () => {
    expect(parseBoolean('true', false, 'X')).toBe(true);
    expect(parseBoolean('0', true, 'X')).toBe(false);
    expect(parseBoolean(undefined, true, 'X')).toBe(true);
    expect(() => parseBoolean('maybe', true, 'X')).toThrow(/X/);
  });

  test('parsePositiveInt validates ranges', () => {
    expect(parsePositiveInt('42', 1, 'N')).toBe(42);
    expect(parsePositiveInt('', 7, 'N')).toBe(7);
    expect(() => parsePositiveInt('0', 1, 'N')).toThrow();
    expect(() => parsePositiveInt('abc', 1, 'N')).toThrow();
  });

  test('parseUrl enforces allowed protocols', () => {
    expect(parseUrl('wss://example.com', 'ws://x', 'WS', ['ws:', 'wss:'])).toContain('wss://example.com');
    expect(() => parseUrl('http://example.com', 'ws://x', 'WS', ['ws:', 'wss:'])).toThrow(/protocol/);
  });

  test('resolveWorkerCount honours overrides and defaults to >= 1', () => {
    expect(resolveWorkerCount('3', false)).toBe(3);
    expect(resolveWorkerCount(undefined, false)).toBeGreaterThanOrEqual(1);
    expect(resolveWorkerCount(undefined, true)).toBeGreaterThanOrEqual(1);
  });
});

test.describe('API status validation', { tag: '@unit' }, () => {
  test('isStatusExpected supports default, number, list and predicate rules', () => {
    expect(isStatusExpected(204)).toBe(true);
    expect(isStatusExpected(404)).toBe(false);
    expect(isStatusExpected(404, 404)).toBe(true);
    expect(isStatusExpected(201, [200, 201])).toBe(true);
    expect(isStatusExpected(503, (status) => status >= 500)).toBe(true);
  });

  test('unexpected status -> FeatureBugError UNEXPECTED_HTTP_STATUS', () => {
    let thrown: unknown;
    try {
      assertExpectedStatus(500, 200, {
        method: 'GET',
        url: 'https://api.example.com/users?token=abc',
        statusText: 'Internal Server Error',
        responseHeaders: {},
        rawText: '{"error":"boom"}',
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(FeatureBugError);
    expect((thrown as FeatureBugError).code).toBe(FeatureBugCode.UNEXPECTED_HTTP_STATUS);
    expect(JSON.stringify((thrown as FeatureBugError).toJSON())).not.toContain('token=abc');
  });
});

test.describe('CleanupRegistry', { tag: '@unit' }, () => {
  test('runs tasks in LIFO order and keeps going after failures', async () => {
    const registry = new CleanupRegistry();
    const order: string[] = [];

    registry.registerCleanup(() => {
      order.push('first');
    }, 'first');
    registry.registerCleanup(() => {
      throw new Error('cleanup failed');
    }, 'failing');
    registry.registerCleanup(async () => {
      order.push('last');
    }, 'last');

    const summary = await registry.runAll();

    expect(order).toEqual(['last', 'first']);
    expect(summary.totalTasks).toBe(3);
    expect(summary.succeededCount).toBe(2);
    expect(summary.failedCount).toBe(1);
    expect(summary.errors[0]?.label).toBe('failing');
    expect(registry.size()).toBe(0);
  });
});
