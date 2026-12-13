/**
 * Unit tests: custom error taxonomy and automatic classification.
 */
import { errors as playwrightErrors, expect, test } from '@playwright/test';
import {
  FeatureBugCode,
  FeatureBugError,
  ScriptError,
  ScriptErrorCode,
  classifyError,
  getErrorClassification,
  isFeatureBugError,
  isScriptError,
} from '@core/errors';

test.describe('Error taxonomy', { tag: '@unit' }, () => {
  test('ScriptError carries category, label, default code and metadata', () => {
    const error = new ScriptError('Locator not found', {
      code: ScriptErrorCode.LOCATOR_NOT_FOUND,
      context: { locator: '#submit' },
      reproductionSteps: ['Open /login', 'Click #submit'],
    });

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ScriptError');
    expect(error.category).toBe('SCRIPT_ERROR');
    expect(error.categoryLabel).toBe('Script Error');
    expect(error.code).toBe(ScriptErrorCode.LOCATOR_NOT_FOUND);
    expect(error.context).toEqual({ locator: '#submit' });
    expect(error.reproductionSteps).toEqual(['Open /login', 'Click #submit']);
    expect(new ScriptError('x').code).toBe(ScriptErrorCode.UNKNOWN_SCRIPT_ERROR);
  });

  test('FeatureBugError carries category, label and default code', () => {
    const error = new FeatureBugError('Unexpected 500', {
      code: FeatureBugCode.UNEXPECTED_HTTP_STATUS,
    });

    expect(error.name).toBe('FeatureBugError');
    expect(error.category).toBe('FEATURE_BUG');
    expect(error.categoryLabel).toBe('Feature Bug');
    expect(new FeatureBugError('x').code).toBe(FeatureBugCode.UNKNOWN_FEATURE_BUG);
  });

  test('type guards distinguish the two categories', () => {
    const script = new ScriptError('a');
    const bug = new FeatureBugError('b');

    expect(isScriptError(script)).toBe(true);
    expect(isScriptError(bug)).toBe(false);
    expect(isFeatureBugError(bug)).toBe(true);
    expect(isFeatureBugError(new Error('plain'))).toBe(false);
  });

  test('toJSON() serializes and redacts secrets in message and context', () => {
    const error = new ScriptError('Login failed with password=hunter2', {
      context: { password: 'hunter2', user: 'qa' },
      cause: new Error('root cause'),
    });

    const json = error.toJSON();
    const serialized = JSON.stringify(json);

    expect(json.name).toBe('ScriptError');
    expect(json.categoryLabel).toBe('Script Error');
    expect(json.context.user).toBe('qa');
    expect(serialized).not.toContain('hunter2');
    expect(json.cause).toMatchObject({ name: 'Error', message: 'root cause' });
  });
});

test.describe('classifyError()', { tag: '@unit' }, () => {
  test('returns existing framework errors unchanged', () => {
    const original = new FeatureBugError('already classified');
    expect(classifyError(original)).toBe(original);
  });

  test('Playwright locator TimeoutError -> ScriptError LOCATOR_TIMEOUT', () => {
    const timeout = new playwrightErrors.TimeoutError(
      'locator.click: Timeout 5000ms exceeded. waiting for locator("#missing")'
    );

    const classified = classifyError(timeout);

    expect(classified).toBeInstanceOf(ScriptError);
    expect(classified.code).toBe(ScriptErrorCode.LOCATOR_TIMEOUT);
    expect(classified.cause).toBe(timeout);
  });

  test('navigation TimeoutError -> ScriptError NAVIGATION_TIMEOUT', () => {
    const timeout = new playwrightErrors.TimeoutError(
      'page.goto: Timeout 15000ms exceeded. navigating to "https://example.com"'
    );

    expect(classifyError(timeout).code).toBe(ScriptErrorCode.NAVIGATION_TIMEOUT);
  });

  test('strict mode violation -> ScriptError STRICT_MODE_VIOLATION', () => {
    const error = new Error('strict mode violation: getByRole("button") resolved to 2 elements');
    expect(classifyError(error).code).toBe(ScriptErrorCode.STRICT_MODE_VIOLATION);
  });

  test('closed browser -> ScriptError PAGE_CLOSED', () => {
    const error = new Error('Target page, context or browser has been closed');
    expect(classifyError(error).code).toBe(ScriptErrorCode.PAGE_CLOSED);
  });

  test('real expect() failure -> FeatureBugError ASSERTION_FAILED', () => {
    let thrown: unknown;
    try {
      expect(1 + 1, 'math works').toBe(3);
    } catch (error) {
      thrown = error;
    }

    const classified = classifyError(thrown);

    expect(classified).toBeInstanceOf(FeatureBugError);
    expect(classified.code).toBe(FeatureBugCode.ASSERTION_FAILED);
  });

  test('web-first assertion timeout is a Feature Bug, not a Script Error', () => {
    const error = new Error(
      'Timed out 5000ms waiting for expect(locator).toHaveText(expected)'
    );
    expect(classifyError(error).category).toBe('FEATURE_BUG');
  });

  test('unknown Error -> ScriptError UNKNOWN_SCRIPT_ERROR with original name', () => {
    const classified = classifyError(new TypeError('x is undefined'));

    expect(classified).toBeInstanceOf(ScriptError);
    expect(classified.code).toBe(ScriptErrorCode.UNKNOWN_SCRIPT_ERROR);
    expect(classified.details.originalErrorName).toBe('TypeError');
  });

  test('non-Error thrown values are wrapped safely', () => {
    const classified = classifyError({ token: 'secret-value', reason: 'odd' });

    expect(classified).toBeInstanceOf(ScriptError);
    expect(JSON.stringify(classified.toJSON())).not.toContain('secret-value');
  });

  test('getErrorClassification() returns a report-ready summary', () => {
    const result = getErrorClassification(new Error('strict mode violation: 3 elements'), {
      context: { page: '/login' },
      reproductionSteps: ['Open /login'],
    });

    expect(result.category).toBe('SCRIPT_ERROR');
    expect(result.categoryLabel).toBe('Script Error');
    expect(result.serialized.context).toEqual({ page: '/login' });
    expect(result.serialized.reproductionSteps).toEqual(['Open /login']);
  });
});
