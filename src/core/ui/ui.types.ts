import type {
  Download,
  FrameLocator,
  Locator,
  Page,
  Response,
  TestInfo,
} from '@playwright/test';
import type { RuntimeConfig } from '@config/index';
import type { ILogger } from '@core/logger';

/**
 * Optional framework step metadata merged cleanly into UI action options.
 * None of these property names exist on Playwright `Locator` or `Page` action options.
 */
export interface UIActionContext {
  /** Human-readable target/step description included in logs, step history, and error reports. */
  readonly description?: string;
  /** Explicit step name override shown in logs and reproduction steps. */
  readonly stepName?: string;
  /** When `true`, suppresses attaching failure artifacts to `testInfo` (for expected-negative checks). */
  readonly suppressFailureArtifacts?: boolean;
}

/**
 * Combines Playwright's native option object with {@link UIActionContext} while keeping
 * native auto-waiting, actionability, strictness, and timeout options intact.
 *
 * @typeParam TNativeOptions - Native Playwright options parameter type (may include `undefined`).
 */
export type WithUIContext<TNativeOptions> = (
  NonNullable<TNativeOptions> extends never
    ? Record<never, never>
    : NonNullable<TNativeOptions>
) &
  UIActionContext;

/** Options for {@link IUIActions.goto}, preserving native `page.goto` options plus {@link UIActionContext}. */
export type UIGotoOptions = WithUIContext<Parameters<Page['goto']>[1]>;

/** Options for {@link IUIActions.reload}, preserving native `page.reload` options plus {@link UIActionContext}. */
export type UIReloadOptions = WithUIContext<Parameters<Page['reload']>[0]>;

/** Supported load states accepted by {@link IUIActions.waitForLoadState}. */
export type UIWaitForLoadStateState = Parameters<Page['waitForLoadState']>[0];

/** Options for {@link IUIActions.waitForLoadState}, preserving native `page.waitForLoadState` options plus {@link UIActionContext}. */
export type UIWaitForLoadStateOptions = WithUIContext<
  Parameters<Page['waitForLoadState']>[1]
>;

/** Options for {@link IUIActions.click}, preserving native `locator.click` options plus {@link UIActionContext}. */
export type UIClickOptions = WithUIContext<Parameters<Locator['click']>[0]>;

/** Options for {@link IUIActions.dblclick}, preserving native `locator.dblclick` options plus {@link UIActionContext}. */
export type UIDblclickOptions = WithUIContext<
  Parameters<Locator['dblclick']>[0]
>;

/** Options for {@link IUIActions.fill}, preserving native `locator.fill` options plus {@link UIActionContext}. */
export type UIFillOptions = WithUIContext<Parameters<Locator['fill']>[1]>;

/** Options for {@link IUIActions.clear}, preserving native `locator.clear` options plus {@link UIActionContext}. */
export type UIClearOptions = WithUIContext<Parameters<Locator['clear']>[0]>;

/** Options for {@link IUIActions.pressSequentially} and {@link IUIActions.type}, preserving native `locator.pressSequentially` options plus {@link UIActionContext}. */
export type UIPressSequentiallyOptions = WithUIContext<
  Parameters<Locator['pressSequentially']>[1]
>;

/** Options for {@link IUIActions.press}, preserving native `locator.press` options plus {@link UIActionContext}. */
export type UIPressOptions = WithUIContext<Parameters<Locator['press']>[1]>;

/** Option selection payload accepted by {@link IUIActions.selectOption} and {@link IUIActions.select}. */
export type UISelectOptionValues = Parameters<Locator['selectOption']>[0];

/** Options for {@link IUIActions.selectOption} and {@link IUIActions.select}, preserving native `locator.selectOption` options plus {@link UIActionContext}. */
export type UISelectOptionOptions = WithUIContext<
  Parameters<Locator['selectOption']>[1]
>;

/** Options for {@link IUIActions.check}, preserving native `locator.check` options plus {@link UIActionContext}. */
export type UICheckOptions = WithUIContext<Parameters<Locator['check']>[0]>;

/** Options for {@link IUIActions.uncheck}, preserving native `locator.uncheck` options plus {@link UIActionContext}. */
export type UIUncheckOptions = WithUIContext<Parameters<Locator['uncheck']>[0]>;

/** Options for {@link IUIActions.hover}, preserving native `locator.hover` options plus {@link UIActionContext}. */
export type UIHoverOptions = WithUIContext<Parameters<Locator['hover']>[0]>;

/** Options for {@link IUIActions.focus}, preserving native `locator.focus` options plus {@link UIActionContext}. */
export type UIFocusOptions = WithUIContext<Parameters<Locator['focus']>[0]>;

/** Options for {@link IUIActions.scrollIntoView}, preserving native `locator.scrollIntoViewIfNeeded` options plus {@link UIActionContext}. */
export type UIScrollIntoViewOptions = WithUIContext<
  Parameters<Locator['scrollIntoViewIfNeeded']>[0]
>;

/** Options for {@link IUIActions.getInputValue}, preserving native `locator.inputValue` options plus {@link UIActionContext}. */
export type UIInputValueOptions = WithUIContext<
  Parameters<Locator['inputValue']>[0]
>;

/** Options for {@link IUIActions.getAttribute}, preserving native `locator.getAttribute` options plus {@link UIActionContext}. */
export type UIGetAttributeOptions = WithUIContext<
  Parameters<Locator['getAttribute']>[1]
>;

/** Options for {@link IUIActions.isVisible}, preserving native `locator.isVisible` options plus {@link UIActionContext}. */
export type UIIsVisibleOptions = WithUIContext<
  Parameters<Locator['isVisible']>[0]
>;

/** Options for {@link IUIActions.isEnabled}, preserving native `locator.isEnabled` options plus {@link UIActionContext}. */
export type UIIsEnabledOptions = WithUIContext<
  Parameters<Locator['isEnabled']>[0]
>;

/** Options for {@link IUIActions.isChecked}, preserving native `locator.isChecked` options plus {@link UIActionContext}. */
export type UIIsCheckedOptions = WithUIContext<
  Parameters<Locator['isChecked']>[0]
>;

/** Options for {@link IUIActions.waitFor}, preserving native `locator.waitFor` options plus {@link UIActionContext}. */
export type UIWaitForOptions = WithUIContext<Parameters<Locator['waitFor']>[0]>;

/** Options for state-specific wait helpers (`waitForVisible`, `waitForHidden`, `waitForAttached`, `waitForDetached`), omitting `state`. */
export type UIWaitStateOptions = WithUIContext<
  Omit<NonNullable<Parameters<Locator['waitFor']>[0]>, 'state'>
>;

/**
 * Options for {@link IUIActions.getText}, extending native `locator.textContent` options
 * and {@link UIActionContext} with inner-text and trimming controls.
 */
export interface UIGetTextOptions
  extends NonNullable<Parameters<Locator['textContent']>[0]>,
    UIActionContext {
  /** Uses `locator.innerText()` when `true`, or `locator.textContent()` when `false`/omitted (default `false`). */
  readonly useInnerText?: boolean;
  /** Trims leading/trailing whitespace when `true` (default `false`). */
  readonly trim?: boolean;
}

/** Options for {@link IUIActions.rightClick}: native `locator.click` options without `button`. */
export type UIRightClickOptions = WithUIContext<
  Omit<NonNullable<Parameters<Locator['click']>[0]>, 'button'>
>;

/** Options for {@link IUIActions.dragTo}, preserving native `locator.dragTo` options plus {@link UIActionContext}. */
export type UIDragToOptions = WithUIContext<Parameters<Locator['dragTo']>[1]>;

/** Files accepted by {@link IUIActions.uploadFiles}: path(s) or in-memory payload(s); `[]` clears the input. */
export type UIUploadFiles = Parameters<Locator['setInputFiles']>[0];

/** Options for {@link IUIActions.uploadFiles}, preserving native `locator.setInputFiles` options plus {@link UIActionContext}. */
export type UIUploadFilesOptions = WithUIContext<
  Parameters<Locator['setInputFiles']>[1]
>;

/** Options for {@link IUIActions.download}. */
export interface UIDownloadOptions extends UIActionContext {
  /** Maximum time (ms) to wait for the click and for the download to start. */
  readonly timeout?: number;
  /** When set, the downloaded file is saved to this path before the method resolves. */
  readonly saveAs?: string;
}

/** Options for {@link IUIActions.handleDialog}. */
export interface UIDialogOptions extends UIActionContext {
  /** Whether to accept or dismiss the dialog (default `'accept'`). */
  readonly action?: 'accept' | 'dismiss';
  /** Text entered into a `prompt()` dialog before accepting. */
  readonly promptText?: string;
  /** Maximum time (ms) to wait for the click and for the dialog to appear. */
  readonly timeout?: number;
}

/** Details of a dialog handled by {@link IUIActions.handleDialog}. */
export interface UIDialogResult {
  /** Dialog type: `alert`, `confirm`, `prompt` or `beforeunload`. */
  readonly type: string;
  /** Message shown by the dialog. */
  readonly message: string;
}

/** Options for {@link IUIActions.clickAndWaitForPopup}. */
export interface UIPopupOptions extends UIActionContext {
  /** Maximum time (ms) to wait for the click, the popup and its load state. */
  readonly timeout?: number;
  /** Load state the popup must reach before it is returned (default `'load'`). */
  readonly waitUntil?: 'load' | 'domcontentloaded' | 'networkidle';
}

/** Options shared by all `expect*` assertion wrappers. */
export interface UIExpectOptions extends UIActionContext {
  /** Maximum time (ms) the assertion retries before failing (defaults to the configured expect timeout). */
  readonly timeout?: number;
}

/** Options for {@link IUIActions.expectText} and {@link IUIActions.expectContainsText}. */
export interface UIExpectTextOptions extends UIExpectOptions {
  /** Case-insensitive comparison when `true`. */
  readonly ignoreCase?: boolean;
  /** Compare against `innerText` instead of `textContent` when `true`. */
  readonly useInnerText?: boolean;
}

/** Expected text value(s) accepted by text assertions. */
export type UIExpectedText = string | RegExp | ReadonlyArray<string | RegExp>;

/**
 * Configuration options used to construct a {@link IUIActions} wrapper instance.
 */
export interface UIActionsOptions {
  /** Playwright `Page` instance bound to this UI wrapper. */
  readonly page: Page;
  /** Logger instance (`logger.child('UI')` is derived internally). */
  readonly logger: ILogger;
  /** Optional Playwright `TestInfo` for attaching failure screenshots, classification, and logs. */
  readonly testInfo?: Pick<TestInfo, 'annotations' | 'attachments' | 'attach'>;
  /** Optional runtime config snapshot. */
  readonly config?: RuntimeConfig;
  /** Maximum number of recent step labels retained in reproduction step history (defaults to `50`). */
  readonly maxStepHistory?: number;
}

/**
 * Public contract for the Playwright UI action wrapper layer.
 * Preserves native `Locator` and `Page` options while providing structured logging,
 * step history tracking, failure artifact attachment, and error classification.
 */
export interface IUIActions {
  /** Bound Playwright `Page` instance. */
  readonly page: Page;

  /**
   * Navigates the page to the target URL.
   *
   * @param url - Absolute or baseURL-relative URL to navigate to.
   * @param options - Optional navigation and UI context options.
   * @returns Main resource {@link Response}, or `null` when none is produced.
   */
  goto(url: string, options?: UIGotoOptions): Promise<Response | null>;

  /**
   * Waits until the page reaches the specified load state.
   *
   * @param state - Target load state (`'load'`, `'domcontentloaded'`, or `'networkidle'`).
   * @param options - Optional wait and UI context options.
   */
  waitForLoadState(
    state?: UIWaitForLoadStateState,
    options?: UIWaitForLoadStateOptions
  ): Promise<void>;

  /**
   * Reloads the current page.
   *
   * @param options - Optional reload and UI context options.
   * @returns Main resource {@link Response}, or `null` when none is produced.
   */
  reload(options?: UIReloadOptions): Promise<Response | null>;

  /**
   * Retrieves the current page document title.
   *
   * @param options - Optional UI action context metadata.
   * @returns Current page title string.
   */
  getPageTitle(options?: UIActionContext): Promise<string>;

  /**
   * Retrieves the current page URL.
   *
   * @param options - Optional UI action context metadata.
   * @returns Current page URL string.
   */
  getCurrentUrl(options?: UIActionContext): Promise<string>;

  /**
   * Clicks the target element using Playwright's native auto-waiting and actionability checks.
   *
   * @param locator - Target element locator.
   * @param options - Optional click and UI context options.
   */
  click(locator: Locator, options?: UIClickOptions): Promise<void>;

  /**
   * Double-clicks the target element.
   *
   * @param locator - Target element locator.
   * @param options - Optional double-click and UI context options.
   */
  dblclick(locator: Locator, options?: UIDblclickOptions): Promise<void>;

  /**
   * Clears and fills an input, textarea, or contenteditable element with the provided value.
   *
   * @param locator - Target input element locator.
   * @param value - Value to set in the element.
   * @param options - Optional fill and UI context options.
   */
  fill(locator: Locator, value: string, options?: UIFillOptions): Promise<void>;

  /**
   * Clears the target input, textarea, or contenteditable element.
   *
   * @param locator - Target input element locator.
   * @param options - Optional clear and UI context options.
   */
  clear(locator: Locator, options?: UIClearOptions): Promise<void>;

  /**
   * Types text character-by-character into the target element (alias of {@link pressSequentially}).
   *
   * @param locator - Target element locator.
   * @param text - Text characters to send sequentially.
   * @param options - Optional keystroke delay and UI context options.
   */
  type(
    locator: Locator,
    text: string,
    options?: UIPressSequentiallyOptions
  ): Promise<void>;

  /**
   * Focuses the target element and sends `keydown`, `keypress`/`input`, and `keyup` events per character.
   *
   * @param locator - Target element locator.
   * @param text - Text characters to send sequentially.
   * @param options - Optional keystroke delay and UI context options.
   */
  pressSequentially(
    locator: Locator,
    text: string,
    options?: UIPressSequentiallyOptions
  ): Promise<void>;

  /**
   * Focuses the target element and presses a key or key combination.
   *
   * @param locator - Target element locator.
   * @param key - Key name or shortcut (e.g., `'Enter'`, `'Control+a'`).
   * @param options - Optional key press and UI context options.
   */
  press(
    locator: Locator,
    key: string,
    options?: UIPressOptions
  ): Promise<void>;

  /**
   * Selects one or more options in a `<select>` element.
   *
   * @param locator - Target `<select>` element locator.
   * @param values - Option value(s), label(s), index(es), or element handle(s) to select.
   * @param options - Optional selection and UI context options.
   * @returns Array of option values successfully selected.
   */
  selectOption(
    locator: Locator,
    values: UISelectOptionValues,
    options?: UISelectOptionOptions
  ): Promise<string[]>;

  /**
   * Selects one or more options in a `<select>` element (alias of {@link selectOption}).
   *
   * @param locator - Target `<select>` element locator.
   * @param values - Option value(s), label(s), index(es), or element handle(s) to select.
   * @param options - Optional selection and UI context options.
   * @returns Array of option values successfully selected.
   */
  select(
    locator: Locator,
    values: UISelectOptionValues,
    options?: UISelectOptionOptions
  ): Promise<string[]>;

  /**
   * Ensures the target checkbox or radio input is checked.
   *
   * @param locator - Target checkbox or radio locator.
   * @param options - Optional check and UI context options.
   */
  check(locator: Locator, options?: UICheckOptions): Promise<void>;

  /**
   * Ensures the target checkbox or radio input is unchecked.
   *
   * @param locator - Target checkbox or radio locator.
   * @param options - Optional uncheck and UI context options.
   */
  uncheck(locator: Locator, options?: UIUncheckOptions): Promise<void>;

  /**
   * Moves the pointer over the target element.
   *
   * @param locator - Target element locator.
   * @param options - Optional hover and UI context options.
   */
  hover(locator: Locator, options?: UIHoverOptions): Promise<void>;

  /**
   * Focuses the target element.
   *
   * @param locator - Target element locator.
   * @param options - Optional focus and UI context options.
   */
  focus(locator: Locator, options?: UIFocusOptions): Promise<void>;

  /**
   * Scrolls the target element into view if needed.
   *
   * @param locator - Target element locator.
   * @param options - Optional scroll and UI context options.
   */
  scrollIntoView(
    locator: Locator,
    options?: UIScrollIntoViewOptions
  ): Promise<void>;

  /**
   * Reads text from the target element using `textContent` or `innerText` with optional trimming.
   *
   * @param locator - Target element locator.
   * @param options - Optional text extraction, trimming, and UI context options.
   * @returns Resolved element text string.
   */
  getText(locator: Locator, options?: UIGetTextOptions): Promise<string>;

  /**
   * Reads the current value of an `<input>`, `<textarea>`, or `<select>` element.
   *
   * @param locator - Target form control locator.
   * @param options - Optional input value and UI context options.
   * @returns Current form element value string.
   */
  getInputValue(
    locator: Locator,
    options?: UIInputValueOptions
  ): Promise<string>;

  /**
   * Reads an attribute value from the target element.
   *
   * @param locator - Target element locator.
   * @param attributeName - Name of the HTML attribute to retrieve.
   * @param options - Optional attribute lookup and UI context options.
   * @returns Attribute value string, or `null` if the attribute is absent.
   */
  getAttribute(
    locator: Locator,
    attributeName: string,
    options?: UIGetAttributeOptions
  ): Promise<string | null>;

  /**
   * Checks whether the target element is currently visible.
   *
   * @param locator - Target element locator.
   * @param options - Optional visibility check and UI context options.
   * @returns `true` if the element is visible.
   */
  isVisible(locator: Locator, options?: UIIsVisibleOptions): Promise<boolean>;

  /**
   * Checks whether the target element is currently enabled.
   *
   * @param locator - Target element locator.
   * @param options - Optional enabled check and UI context options.
   * @returns `true` if the element is enabled.
   */
  isEnabled(locator: Locator, options?: UIIsEnabledOptions): Promise<boolean>;

  /**
   * Checks whether the target checkbox or radio element is currently checked.
   *
   * @param locator - Target checkbox or radio locator.
   * @param options - Optional checked state check and UI context options.
   * @returns `true` if the element is checked.
   */
  isChecked(locator: Locator, options?: UIIsCheckedOptions): Promise<boolean>;

  /**
   * Waits until the target element satisfies the specified DOM/visibility state.
   *
   * @param locator - Target element locator.
   * @param options - Optional state, timeout, and UI context options.
   */
  waitFor(locator: Locator, options?: UIWaitForOptions): Promise<void>;

  /**
   * Waits until the target element becomes visible (`state: 'visible'`).
   *
   * @param locator - Target element locator.
   * @param options - Optional timeout, signal, and UI context options.
   */
  waitForVisible(locator: Locator, options?: UIWaitStateOptions): Promise<void>;

  /**
   * Waits until the target element becomes hidden (`state: 'hidden'`).
   *
   * @param locator - Target element locator.
   * @param options - Optional timeout, signal, and UI context options.
   */
  waitForHidden(locator: Locator, options?: UIWaitStateOptions): Promise<void>;

  /**
   * Waits until the target element is attached to the DOM (`state: 'attached'`).
   *
   * @param locator - Target element locator.
   * @param options - Optional timeout, signal, and UI context options.
   */
  waitForAttached(locator: Locator, options?: UIWaitStateOptions): Promise<void>;

  /**
   * Waits until the target element is detached from the DOM (`state: 'detached'`).
   *
   * @param locator - Target element locator.
   * @param options - Optional timeout, signal, and UI context options.
   */
  waitForDetached(locator: Locator, options?: UIWaitStateOptions): Promise<void>;

  // ---------------------------------------------------------------------------
  // Advanced interactions
  // ---------------------------------------------------------------------------

  /** Right-clicks (context-clicks) the target element. */
  rightClick(locator: Locator, options?: UIRightClickOptions): Promise<void>;

  /** Drags the source element and drops it onto the target element. */
  dragTo(
    source: Locator,
    target: Locator,
    options?: UIDragToOptions
  ): Promise<void>;

  /**
   * Sets the files of an `<input type="file">`. Only file names and counts are logged, never contents.
   * Pass `[]` to clear the selection.
   */
  uploadFiles(
    locator: Locator,
    files: UIUploadFiles,
    options?: UIUploadFilesOptions
  ): Promise<void>;

  /**
   * Clicks the trigger element and waits for the resulting download.
   *
   * @returns The Playwright `Download` (already saved when `options.saveAs` is set).
   */
  download(trigger: Locator, options?: UIDownloadOptions): Promise<Download>;

  /**
   * Clicks the trigger element and accepts or dismisses the `alert`/`confirm`/`prompt` it opens.
   *
   * @returns The dialog type and message.
   */
  handleDialog(
    trigger: Locator,
    options?: UIDialogOptions
  ): Promise<UIDialogResult>;

  /**
   * Clicks the trigger element and waits for the new tab/window it opens.
   *
   * @returns The popup `Page`; wrap it with {@link forPage} to keep using framework actions.
   */
  clickAndWaitForPopup(
    trigger: Locator,
    options?: UIPopupOptions
  ): Promise<Page>;

  /**
   * Returns a `FrameLocator` for an iframe. Locators created from it work with every wrapper method.
   *
   * @param selector - CSS selector of the `<iframe>` element.
   */
  frame(selector: string): FrameLocator;

  /**
   * Creates a wrapper bound to another page (e.g. a popup) that shares this wrapper's logger and test info.
   */
  forPage(page: Page): IUIActions;

  // ---------------------------------------------------------------------------
  // Assertions (auto-retrying; failures are classified as Feature Bug)
  // ---------------------------------------------------------------------------

  /** Asserts the element is visible. */
  expectVisible(locator: Locator, options?: UIExpectOptions): Promise<void>;

  /** Asserts the element is hidden or absent. */
  expectHidden(locator: Locator, options?: UIExpectOptions): Promise<void>;

  /** Asserts the element's full text matches. */
  expectText(
    locator: Locator,
    expected: UIExpectedText,
    options?: UIExpectTextOptions
  ): Promise<void>;

  /** Asserts the element's text contains the expected value. */
  expectContainsText(
    locator: Locator,
    expected: UIExpectedText,
    options?: UIExpectTextOptions
  ): Promise<void>;

  /** Asserts the form control's value. Only the expected value's length is logged. */
  expectValue(
    locator: Locator,
    expected: string | RegExp,
    options?: UIExpectOptions
  ): Promise<void>;

  /** Asserts the number of elements matched by the locator. */
  expectCount(
    locator: Locator,
    count: number,
    options?: UIExpectOptions
  ): Promise<void>;

  /** Asserts the element is enabled. */
  expectEnabled(locator: Locator, options?: UIExpectOptions): Promise<void>;

  /** Asserts the element is disabled. */
  expectDisabled(locator: Locator, options?: UIExpectOptions): Promise<void>;

  /** Asserts a checkbox/radio is checked (`checked: true`, default) or unchecked (`checked: false`). */
  expectChecked(
    locator: Locator,
    options?: UIExpectOptions & { readonly checked?: boolean }
  ): Promise<void>;

  /** Asserts the element has the attribute with the expected value. */
  expectAttribute(
    locator: Locator,
    name: string,
    expected: string | RegExp,
    options?: UIExpectOptions
  ): Promise<void>;

  /** Asserts the page URL. */
  expectUrl(expected: string | RegExp, options?: UIExpectOptions): Promise<void>;

  /** Asserts the page title. */
  expectTitle(
    expected: string | RegExp,
    options?: UIExpectOptions
  ): Promise<void>;

  /**
   * Returns a read-only snapshot of recent UI step descriptions recorded for reproduction reporting.
   *
   * @returns Read-only array of recorded step labels.
   */
  getStepHistory(): readonly string[];
}
