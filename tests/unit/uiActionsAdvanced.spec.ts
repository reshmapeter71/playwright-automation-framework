/**
 * Unit tests: advanced `UIActions` wrappers (right-click, drag & drop, upload, download, dialogs,
 * popups, iframes) and the `expect*` assertion wrappers, against an in-memory page.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { FeatureBugError, FeatureBugCode, ScriptError, ScriptErrorCode } from '@core/errors';
import { createLogger, type ILogger } from '@core/logger';
import { createUIActions, type UIActions } from '@core/ui';
import { createTestInfoStub, type TestInfoStub } from './helpers/testInfoStub';

const PLAYGROUND_HTML = `
  <title>Playground</title>
  <p id="status"></p>
  <div id="menu-target" oncontextmenu="event.preventDefault(); document.getElementById('status').textContent = 'context-menu'">Right-click me</div>

  <div id="card" draggable="true" ondragstart="event.dataTransfer.setData('text/plain', 'card')">Card</div>
  <div id="done-column" style="width:200px;height:80px;border:1px solid"
       ondragover="event.preventDefault()"
       ondrop="event.preventDefault(); document.getElementById('status').textContent = 'dropped ' + event.dataTransfer.getData('text/plain')">Done</div>

  <input id="file" type="file" multiple
         onchange="document.getElementById('status').textContent = Array.from(this.files).map(f => f.name).join(',')" />

  <a id="export" download="report.txt" href="data:text/plain,hello%20report">Export</a>

  <button id="delete" onclick="document.getElementById('status').textContent = confirm('Delete item?') ? 'deleted' : 'kept'">Delete</button>
  <button id="rename" onclick="document.getElementById('status').textContent = 'name=' + prompt('New name?')">Rename</button>
  <button id="no-dialog">No dialog</button>

  <button id="open-help" onclick="const w = window.open(''); w.document.write('<title>Help</title><h1 id=help>Help centre</h1>'); w.document.close();">Help</button>

  <iframe id="widget" srcdoc="<button id='inner' onclick=&quot;this.textContent='clicked'&quot;>Inner</button>"></iframe>

  <ul><li class="item">One</li><li class="item">Two</li></ul>
  <input id="email" value="qa@example.com" />
  <input id="terms" type="checkbox" checked />
  <button id="locked" disabled aria-label="Locked">Locked</button>
`;

let logger: ILogger;
let testInfoStub: TestInfoStub;
let ui: UIActions;

test.beforeEach(async ({ page }) => {
  logger = createLogger({ level: 'debug', scope: 'TEST', enableConsole: false });
  testInfoStub = createTestInfoStub();
  ui = createUIActions({ page, logger, testInfo: testInfoStub });
  await page.setContent(PLAYGROUND_HTML);
});

test.describe('UIActions: advanced interactions', { tag: '@unit' }, () => {
  test('rightClick opens the context menu handler', async ({ page }) => {
    await ui.rightClick(page.locator('#menu-target'));
    await ui.expectText(page.locator('#status'), 'context-menu');
  });

  test('dragTo drops the source onto the target', async ({ page }) => {
    await ui.dragTo(page.locator('#card'), page.locator('#done-column'));
    await ui.expectText(page.locator('#status'), 'dropped card');
  });

  test('uploadFiles sets files and logs names only, never contents', async ({ page }) => {
    await ui.uploadFiles(page.locator('#file'), [
      { name: 'a.csv', mimeType: 'text/csv', buffer: Buffer.from('top-secret-content') },
      { name: 'b.txt', mimeType: 'text/plain', buffer: Buffer.from('x') },
    ]);

    await ui.expectText(page.locator('#status'), 'a.csv,b.txt');
    const logged = JSON.stringify(logger.getEntries());
    expect(logged).toContain('a.csv');
    expect(logged).not.toContain('top-secret-content');
  });

  test('download returns the file and can save it', async ({ page }, testInfo) => {
    const target = testInfo.outputPath('report.txt');
    const download = await ui.download(page.locator('#export'), { saveAs: target });

    expect(download.suggestedFilename()).toBe('report.txt');
    expect(fs.readFileSync(target, 'utf8')).toBe('hello report');
    expect(path.basename(target)).toBe('report.txt');
  });

  test('handleDialog accepts and dismisses confirm dialogs', async ({ page }) => {
    const accepted = await ui.handleDialog(page.locator('#delete'));
    expect(accepted).toEqual({ type: 'confirm', message: 'Delete item?' });
    await ui.expectText(page.locator('#status'), 'deleted');

    await ui.handleDialog(page.locator('#delete'), { action: 'dismiss' });
    await ui.expectText(page.locator('#status'), 'kept');
  });

  test('handleDialog types into prompt dialogs', async ({ page }) => {
    const result = await ui.handleDialog(page.locator('#rename'), { promptText: 'Renamed' });
    expect(result.type).toBe('prompt');
    await ui.expectText(page.locator('#status'), 'name=Renamed');
  });

  test('handleDialog fails clearly when no dialog appears', async ({ page }) => {
    const error = await ui
      .handleDialog(page.locator('#no-dialog'), { timeout: 500 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ScriptError);
    expect((error as ScriptError).code).toBe(ScriptErrorCode.ACTION_EXECUTION_FAILED);
    expect((error as ScriptError).message).toContain('No dialog appeared');
  });

  test('clickAndWaitForPopup + forPage drive the new window', async ({ page }) => {
    const popup = await ui.clickAndWaitForPopup(page.locator('#open-help'));
    const popupUi = ui.forPage(popup);

    await popupUi.expectTitle('Help');
    await popupUi.expectText(popup.locator('#help'), 'Help centre');
    await popup.close();
  });

  test('frame() locators work with every wrapper method', async () => {
    const inner = ui.frame('#widget').locator('#inner');
    await ui.click(inner);
    await ui.expectText(inner, 'clicked');
  });
});

test.describe('UIActions: assertion wrappers', { tag: '@unit' }, () => {
  test('passing assertions are logged as completed steps', async ({ page }) => {
    await ui.expectVisible(page.locator('#menu-target'));
    await ui.expectHidden(page.locator('#does-not-exist'));
    await ui.expectContainsText(page.locator('#menu-target'), 'Right');
    await ui.expectText(page.locator('#menu-target'), 'right-click me', { ignoreCase: true });
    await ui.expectText(page.locator('.item'), ['One', 'Two']);
    await ui.expectCount(page.locator('.item'), 2);
    await ui.expectValue(page.locator('#email'), 'qa@example.com');
    await ui.expectChecked(page.locator('#terms'));
    await ui.expectDisabled(page.locator('#locked'));
    await ui.expectEnabled(page.locator('#delete'));
    await ui.expectAttribute(page.locator('#locked'), 'aria-label', 'Locked');
    await ui.expectTitle('Playground');
    await ui.expectUrl('about:blank');

    expect(ui.getStepHistory().join('\n')).toContain('expectCount');
    expect(logger.getEntries().some((entry) => entry.level === 'error')).toBe(false);
    // expectValue logs only the expected length, never the value.
    expect(JSON.stringify(logger.getEntries())).not.toContain('qa@example.com');
  });

  test('failed assertion -> FeatureBugError ASSERTION_FAILED with evidence attached', async ({ page }) => {
    const error = await ui
      .expectText(page.locator('#menu-target'), 'Wrong text', { timeout: 300 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(FeatureBugError);
    expect((error as FeatureBugError).code).toBe(FeatureBugCode.ASSERTION_FAILED);

    const attachmentNames = testInfoStub.attachments.map((attachment) => attachment.name);
    expect(attachmentNames).toContain('error-classification.json');
    expect(attachmentNames).toContain('failure-screenshot.png');
    expect(logger.getEntries().some((entry) => entry.level === 'error')).toBe(true);
  });

  test('expectChecked({ checked: false }) asserts an unchecked box', async ({ page }) => {
    const error = await ui
      .expectChecked(page.locator('#terms'), { checked: false, timeout: 300 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(FeatureBugError);
  });
});
