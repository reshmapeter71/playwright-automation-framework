/**
 * Unit tests: `UIActions` wrapper behaviour against an in-memory page (`page.setContent`).
 *
 * Verifies that wrappers (1) delegate to native Playwright actions, (2) log structured steps,
 * (3) classify failures as `ScriptError` and (4) attach classification + screenshot artifacts.
 */
import { expect, test } from '@playwright/test';
import { ScriptError, ScriptErrorCode } from '@core/errors';
import { createLogger, type ILogger } from '@core/logger';
import { createUIActions, type UIActions } from '@core/ui';
import { createTestInfoStub, type TestInfoStub } from './helpers/testInfoStub';

const FORM_HTML = `
  <h1 id="title">Profile</h1>
  <label for="name">Name</label><input id="name" />
  <label for="role">Role</label>
  <select id="role"><option value="viewer">Viewer</option><option value="admin">Admin</option></select>
  <label><input id="agree" type="checkbox" /> Agree</label>
  <button id="save" onclick="document.getElementById('status').textContent = 'Saved ' + document.getElementById('name').value">Save</button>
  <button id="disabled" disabled>Disabled</button>
  <p id="status"></p>
  <div id="later" hidden>Appears later</div>
  <script>setTimeout(() => { document.getElementById('later').hidden = false; }, 300);</script>
`;

let logger: ILogger;
let testInfoStub: TestInfoStub;
let ui: UIActions;

test.beforeEach(async ({ page }) => {
  logger = createLogger({ level: 'debug', scope: 'TEST', enableConsole: false });
  testInfoStub = createTestInfoStub();
  ui = createUIActions({ page, logger, testInfo: testInfoStub });
  await page.setContent(FORM_HTML);
});

test.describe('UIActions: happy path', { tag: '@unit' }, () => {
  test('fill + click + getText drive the page', async ({ page }) => {
    await ui.fill(page.locator('#name'), 'Grace');
    await ui.click(page.locator('#save'));

    expect(await ui.getText(page.locator('#status'))).toBe('Saved Grace');
    expect(await ui.getInputValue(page.locator('#name'))).toBe('Grace');
  });

  test('select, check and state queries', async ({ page }) => {
    await ui.selectOption(page.locator('#role'), 'admin');
    await ui.check(page.locator('#agree'));

    await expect(page.locator('#role')).toHaveValue('admin');
    expect(await ui.isChecked(page.locator('#agree'))).toBe(true);
    expect(await ui.isEnabled(page.locator('#disabled'))).toBe(false);
    expect(await ui.isVisible(page.locator('#title'))).toBe(true);
  });

  test('waitForVisible keeps Playwright auto-waiting', async ({ page }) => {
    await ui.waitForVisible(page.locator('#later'));
    expect(await ui.getText(page.locator('#later'))).toBe('Appears later');
  });

  test('every action is recorded as a structured step', async ({ page }) => {
    await ui.fill(page.locator('#name'), 'secret-value', { description: 'Type name' });
    await ui.click(page.locator('#save'));

    expect(ui.getStepHistory().length).toBeGreaterThanOrEqual(2);
    expect(ui.getStepHistory().join('\n')).toContain('Type name');

    const entries = logger.getEntries();
    expect(entries.length).toBeGreaterThan(0);
    // Typed values are never logged, only their length.
    expect(JSON.stringify(entries)).not.toContain('secret-value');
  });
});

test.describe('UIActions: failure handling', { tag: '@unit' }, () => {
  test('missing element -> ScriptError LOCATOR_TIMEOUT with artifacts attached', async ({ page }) => {
    const error = await ui
      .click(page.locator('#does-not-exist'), { timeout: 300, description: 'Click ghost button' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ScriptError);
    expect((error as ScriptError).code).toBe(ScriptErrorCode.LOCATOR_TIMEOUT);

    const annotationTypes = testInfoStub.annotations.map((annotation) => annotation.type);
    expect(annotationTypes).toContain('error_category');

    const attachmentNames = testInfoStub.attachments.map((attachment) => attachment.name);
    expect(attachmentNames).toContain('error-classification.json');
    expect(attachmentNames).toContain('failure-screenshot.png');
  });

  test('strict mode violation is classified as a ScriptError', async ({ page }) => {
    // Strict-mode violations fail immediately; the generous timeout only guards against a slow,
    // heavily-loaded machine timing out before the locator is even resolved.
    const error = await ui
      .click(page.locator('button'), { timeout: 5_000 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ScriptError);
    expect((error as ScriptError).code).toBe(ScriptErrorCode.STRICT_MODE_VIOLATION);
  });

  test('suppressFailureArtifacts skips attachments but still throws', async ({ page }) => {
    const error = await ui
      .click(page.locator('#does-not-exist'), { timeout: 300, suppressFailureArtifacts: true })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ScriptError);
    expect(testInfoStub.attachments).toHaveLength(0);
  });

  test('failures are logged at error level', async ({ page }) => {
    await ui.fill(page.locator('#nope'), 'x', { timeout: 200 }).catch(() => undefined);

    expect(logger.getEntries().some((entry) => entry.level === 'error')).toBe(true);
  });
});
