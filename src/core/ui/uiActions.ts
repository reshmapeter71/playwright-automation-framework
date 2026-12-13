import path from 'node:path';
import {
  expect,
  test,
  type Dialog,
  type Download,
  type FrameLocator,
  type Locator,
  type Page,
  type Response,
  type TestInfo,
} from '@playwright/test';
import {
  ScriptError,
  ScriptErrorCode,
  classifyError,
  isScriptError,
} from '@core/errors';
import { attachFailureArtifacts, type ILogger } from '@core/logger';
import {
  maskStringSecrets,
  sanitizeRecord,
  sanitizeUrl,
} from '@utils/sanitization';
import type {
  IUIActions,
  UIActionContext,
  UIActionsOptions,
  UICheckOptions,
  UIClearOptions,
  UIClickOptions,
  UIDblclickOptions,
  UIDialogOptions,
  UIDialogResult,
  UIDownloadOptions,
  UIDragToOptions,
  UIExpectOptions,
  UIExpectTextOptions,
  UIExpectedText,
  UIFillOptions,
  UIPopupOptions,
  UIRightClickOptions,
  UIUploadFiles,
  UIUploadFilesOptions,
  UIFocusOptions,
  UIGetAttributeOptions,
  UIGetTextOptions,
  UIGotoOptions,
  UIHoverOptions,
  UIInputValueOptions,
  UIIsCheckedOptions,
  UIIsEnabledOptions,
  UIIsVisibleOptions,
  UIPressOptions,
  UIPressSequentiallyOptions,
  UIReloadOptions,
  UIScrollIntoViewOptions,
  UISelectOptionOptions,
  UISelectOptionValues,
  UIUncheckOptions,
  UIWaitForLoadStateOptions,
  UIWaitForLoadStateState,
  UIWaitForOptions,
  UIWaitStateOptions,
} from './ui.types';

const DEFAULT_MAX_STEP_HISTORY = 50;
/** Default wait (ms) for a dialog to appear after clicking its trigger. */
const DEFAULT_EVENT_TIMEOUT_MS = 10_000;

const UI_CONTEXT_OPTION_KEYS: ReadonlySet<string> = new Set([
  'description',
  'stepName',
  'suppressFailureArtifacts',
]);

type LocatorWaitState = 'visible' | 'hidden' | 'attached' | 'detached';

interface SeparatedStepOptions<TNativeOptions> {
  readonly stepMeta: UIActionContext;
  readonly nativeOptions: TNativeOptions | undefined;
}

interface ExecuteStepParams<T> {
  readonly actionName: string;
  readonly targetLabel: string;
  readonly stepMeta: UIActionContext;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly isNavigation?: boolean;
  readonly operation: () => Promise<T>;
}

/**
 * Validates and resolves the maximum step history capacity as a positive integer (`>= 1`).
 */
function resolveMaxStepHistory(maxStepHistory: number | undefined): number {
  const resolved = maxStepHistory ?? DEFAULT_MAX_STEP_HISTORY;
  if (!Number.isInteger(resolved) || resolved < 1) {
    throw new ScriptError(
      `Invalid maxStepHistory (${resolved}): expected a positive integer >= 1.`,
      {
        code: ScriptErrorCode.CONFIG_INVALID,
        context: { maxStepHistory: resolved },
      }
    );
  }
  return resolved;
}

/**
 * Separates framework step metadata (`UIActionContext` and optional extra wrapper keys)
 * from native Playwright options, returning `undefined` for `nativeOptions` when no native
 * properties remain.
 */
function splitStepOptions<
  TOptions extends UIActionContext,
  TExtraKey extends keyof TOptions = never,
>(
  options: TOptions | undefined,
  extraStepKeys: readonly TExtraKey[] = []
): SeparatedStepOptions<Omit<TOptions, keyof UIActionContext | TExtraKey>> {
  if (options === undefined || options === null) {
    return {
      stepMeta: {},
      nativeOptions: undefined,
    };
  }

  const stepMeta: UIActionContext = {
    ...(options.description !== undefined
      ? { description: options.description }
      : {}),
    ...(options.stepName !== undefined ? { stepName: options.stepName } : {}),
    ...(options.suppressFailureArtifacts !== undefined
      ? { suppressFailureArtifacts: options.suppressFailureArtifacts }
      : {}),
  };

  const excludedKeys =
    extraStepKeys.length > 0
      ? new Set<string>([
          ...UI_CONTEXT_OPTION_KEYS,
          ...(extraStepKeys as readonly string[]),
        ])
      : UI_CONTEXT_OPTION_KEYS;

  const cleanNative: Record<string, unknown> = {};
  let hasNativeKeys = false;

  for (const [key, value] of Object.entries(options)) {
    if (excludedKeys.has(key) || value === undefined) {
      continue;
    }

    Object.defineProperty(cleanNative, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    hasNativeKeys = true;
  }

  return {
    stepMeta,
    nativeOptions: hasNativeKeys
      ? (cleanNative as Omit<TOptions, keyof UIActionContext | TExtraKey>)
      : undefined,
  };
}

/**
 * Resolves a human-readable, secret-sanitized label for a Playwright {@link Locator}.
 * Checks explicit `description`, then `locator.description()`, then `locator.toString()`.
 */
function resolveLocatorLabel(locator: Locator, description?: string): string {
  const explicitDescription = description?.trim();
  if (explicitDescription !== undefined && explicitDescription !== '') {
    return maskStringSecrets(explicitDescription);
  }

  if (typeof locator.description === 'function') {
    try {
      const locatorDescription = locator.description()?.trim();
      if (locatorDescription !== undefined && locatorDescription !== '') {
        return maskStringSecrets(locatorDescription);
      }
    } catch {
      // Fall back to locator.toString() if a mocked or detached locator throws.
    }
  }

  let fallback = 'Locator';
  try {
    const stringified = locator.toString();
    if (typeof stringified === 'string' && stringified.trim() !== '') {
      fallback = stringified.trim();
    }
  } catch {
    fallback = 'Locator';
  }

  return maskStringSecrets(fallback);
}

/**
 * Resolves a human-readable, secret-sanitized label for a page-level operation.
 */
function resolvePageTargetLabel(
  description: string | undefined,
  fallback: string
): string {
  const explicit = description?.trim();
  if (explicit !== undefined && explicit !== '') {
    return maskStringSecrets(explicit);
  }
  return maskStringSecrets(fallback);
}

/**
 * Best-effort helper reading and sanitizing the current page URL without throwing on mocks.
 */
function safeGetPageUrl(page: Page): string | undefined {
  try {
    if (typeof page?.url !== 'function') {
      return undefined;
    }
    const rawUrl = page.url();
    if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
      return undefined;
    }
    return sanitizeUrl(rawUrl);
  } catch {
    return undefined;
  }
}

/**
 * Detects whether execution is currently inside an active Playwright test context
 * where `test.step()` is permitted.
 */
function isInsidePlaywrightTest(): boolean {
  try {
    return typeof test?.info === 'function' && test.info() !== undefined;
  } catch {
    return false;
  }
}

/**
 * Extracts `timeout` from sanitized native options when explicitly provided by the caller.
 */
function extractTimeoutMetadata(
  nativeOptions: Readonly<Record<string, unknown>> | undefined
): Readonly<Record<string, unknown>> {
  if (
    nativeOptions !== undefined &&
    'timeout' in nativeOptions &&
    nativeOptions.timeout !== undefined
  ) {
    return { timeout: nativeOptions.timeout };
  }
  return {};
}

/**
 * Converts an expected text/URL/title value into a secret-masked, log-friendly form.
 */
function describeExpected(expected: UIExpectedText): string | string[] {
  const describeOne = (value: string | RegExp): string =>
    maskStringSecrets(typeof value === 'string' ? value : String(value));
  return typeof expected === 'string' || expected instanceof RegExp
    ? describeOne(expected)
    : expected.map(describeOne);
}

/**
 * Picks the text-matching options (`ignoreCase`, `useInnerText`) that were explicitly provided.
 */
function textMatchOptions(options: UIExpectTextOptions | undefined): {
  ignoreCase?: boolean;
  useInnerText?: boolean;
} {
  return {
    ...(options?.ignoreCase !== undefined
      ? { ignoreCase: options.ignoreCase }
      : {}),
    ...(options?.useInnerText !== undefined
      ? { useInnerText: options.useInnerText }
      : {}),
  };
}

/**
 * Summarises an upload payload as a file count plus base names (never paths or contents).
 */
function describeUploadFiles(files: UIUploadFiles): {
  fileCount: number;
  fileNames: string[];
} {
  const list: ReadonlyArray<string | { name: string }> = Array.isArray(files)
    ? files
    : [files as string | { name: string }];
  const fileNames = list.map((file) =>
    maskStringSecrets(
      typeof file === 'string' ? path.basename(file) : String(file.name)
    )
  );
  return { fileCount: fileNames.length, fileNames };
}

/**
 * Playwright UI action wrapper providing structured scoped logging, bounded step history,
 * `test.step` integration, secret-safe metadata, error classification, and failure artifact
 * attachment while preserving Playwright's native auto-waiting and actionability checks.
 */
export class UIActions implements IUIActions {
  /** Bound Playwright `Page` instance. */
  readonly page: Page;

  private readonly logger: ILogger;
  private readonly testInfo?: Pick<
    TestInfo,
    'annotations' | 'attachments' | 'attach'
  >;
  private readonly maxStepHistory: number;
  private readonly stepHistory: string[];
  private readonly constructionOptions: UIActionsOptions;

  /**
   * Constructs a {@link UIActions} wrapper bound to a Playwright {@link Page}.
   *
   * @param options - Page instance, logger, optional `TestInfo`, config, and step history limit.
   * @throws {ScriptError} With code {@link ScriptErrorCode.CONFIG_INVALID} when `page`, `logger`,
   *   or `maxStepHistory` is invalid.
   */
  constructor(options: UIActionsOptions) {
    if (options?.page === undefined || options?.page === null) {
      throw new ScriptError('UIActions requires a valid Playwright Page.', {
        code: ScriptErrorCode.CONFIG_INVALID,
        context: { component: 'UIActions' },
      });
    }

    if (
      options?.logger === undefined ||
      options?.logger === null ||
      typeof options.logger.child !== 'function'
    ) {
      throw new ScriptError('UIActions requires a valid ILogger instance.', {
        code: ScriptErrorCode.CONFIG_INVALID,
        context: { component: 'UIActions' },
      });
    }

    this.page = options.page;
    this.logger = options.logger.child('UI');
    if (options.testInfo !== undefined) {
      this.testInfo = options.testInfo;
    }
    this.maxStepHistory = resolveMaxStepHistory(options.maxStepHistory);
    this.stepHistory = [];
    this.constructionOptions = options;
  }

  /**
   * Navigates the page to the target URL.
   *
   * @param url - Absolute or `baseURL`-relative URL to navigate to.
   * @param options - Optional navigation and UI context options.
   * @returns Main resource {@link Response}, or `null` when none is produced.
   * @throws {ScriptError} With code {@link ScriptErrorCode.INVALID_TEST_DATA} if `url` is blank.
   * @throws {ScriptError} With code {@link ScriptErrorCode.NAVIGATION_TIMEOUT} on navigation timeout.
   */
  goto(url: string, options?: UIGotoOptions): Promise<Response | null> {
    const { stepMeta, nativeOptions } = splitStepOptions(options);
    const trimmedUrl = typeof url === 'string' ? url.trim() : '';
    const safeUrl = trimmedUrl !== '' ? sanitizeUrl(url) : '<empty>';
    const safeDescription = stepMeta.description?.trim();
    const targetLabel =
      safeDescription !== undefined && safeDescription !== ''
        ? `${maskStringSecrets(safeDescription)} (${safeUrl})`
        : safeUrl;

    return this.executeStep({
      actionName: 'goto',
      targetLabel,
      stepMeta,
      isNavigation: true,
      metadata: {
        url: safeUrl,
        ...extractTimeoutMetadata(nativeOptions),
      },
      operation: async () => {
        if (trimmedUrl === '') {
          throw new ScriptError('Navigation URL must be a non-empty string.', {
            code: ScriptErrorCode.INVALID_TEST_DATA,
            context: { action: 'goto', url: safeUrl },
            reproductionSteps: [...this.stepHistory],
          });
        }

        return nativeOptions !== undefined
          ? this.page.goto(url, nativeOptions)
          : this.page.goto(url);
      },
    });
  }

  /**
   * Waits until the page reaches the specified load state.
   *
   * @param state - Target load state (`'load'`, `'domcontentloaded'`, or `'networkidle'`).
   * @param options - Optional wait and UI context options.
   */
  waitForLoadState(
    state?: UIWaitForLoadStateState,
    options?: UIWaitForLoadStateOptions
  ): Promise<void> {
    const { stepMeta, nativeOptions } = splitStepOptions(options);
    const resolvedState = state ?? 'load';
    const pageUrl = safeGetPageUrl(this.page);
    const targetLabel = resolvePageTargetLabel(
      stepMeta.description,
      resolvedState
    );

    return this.executeStep({
      actionName: 'waitForLoadState',
      targetLabel,
      stepMeta,
      isNavigation: true,
      metadata: {
        state: resolvedState,
        ...(pageUrl !== undefined ? { url: pageUrl } : {}),
        ...extractTimeoutMetadata(nativeOptions),
      },
      operation: async () => {
        if (nativeOptions !== undefined) {
          await this.page.waitForLoadState(state, nativeOptions);
          return;
        }
        if (state !== undefined) {
          await this.page.waitForLoadState(state);
          return;
        }
        await this.page.waitForLoadState();
      },
    });
  }

  /**
   * Reloads the current page.
   *
   * @param options - Optional reload and UI context options.
   * @returns Main resource {@link Response}, or `null` when none is produced.
   */
  reload(options?: UIReloadOptions): Promise<Response | null> {
    const { stepMeta, nativeOptions } = splitStepOptions(options);
    const pageUrl = safeGetPageUrl(this.page);
    const targetLabel = resolvePageTargetLabel(
      stepMeta.description,
      pageUrl ?? 'current page'
    );

    return this.executeStep({
      actionName: 'reload',
      targetLabel,
      stepMeta,
      isNavigation: true,
      metadata: {
        ...(pageUrl !== undefined ? { url: pageUrl } : {}),
        ...extractTimeoutMetadata(nativeOptions),
      },
      operation: () =>
        nativeOptions !== undefined
          ? this.page.reload(nativeOptions)
          : this.page.reload(),
    });
  }

  /**
   * Retrieves the current page document title.
   *
   * @param options - Optional UI action context metadata.
   * @returns Current page title string.
   */
  getPageTitle(options?: UIActionContext): Promise<string> {
    const { stepMeta } = splitStepOptions(options);
    const pageUrl = safeGetPageUrl(this.page);
    const targetLabel = resolvePageTargetLabel(
      stepMeta.description,
      pageUrl ?? 'current page'
    );

    return this.executeStep({
      actionName: 'getPageTitle',
      targetLabel,
      stepMeta,
      metadata: {
        ...(pageUrl !== undefined ? { url: pageUrl } : {}),
      },
      operation: () => this.page.title(),
    });
  }

  /**
   * Retrieves the current page URL.
   *
   * @param options - Optional UI action context metadata.
   * @returns Current page URL string.
   */
  getCurrentUrl(options?: UIActionContext): Promise<string> {
    const { stepMeta } = splitStepOptions(options);
    const pageUrl = safeGetPageUrl(this.page);
    const targetLabel = resolvePageTargetLabel(
      stepMeta.description,
      pageUrl ?? 'current page'
    );

    return this.executeStep({
      actionName: 'getCurrentUrl',
      targetLabel,
      stepMeta,
      metadata: {
        ...(pageUrl !== undefined ? { url: pageUrl } : {}),
      },
      operation: async () => this.page.url(),
    });
  }

  /**
   * Clicks the target element using Playwright's native auto-waiting and actionability checks.
   *
   * @param locator - Target element locator.
   * @param options - Optional click and UI context options.
   */
  click(locator: Locator, options?: UIClickOptions): Promise<void> {
    return this.executeLocatorAction('click', locator, options, (native) =>
      native !== undefined ? locator.click(native) : locator.click()
    );
  }

  /**
   * Double-clicks the target element.
   *
   * @param locator - Target element locator.
   * @param options - Optional double-click and UI context options.
   */
  dblclick(locator: Locator, options?: UIDblclickOptions): Promise<void> {
    return this.executeLocatorAction('dblclick', locator, options, (native) =>
      native !== undefined ? locator.dblclick(native) : locator.dblclick()
    );
  }

  /**
   * Clears and fills an input, textarea, or contenteditable element with the provided value.
   * Never logs the raw input value; only `{ valueLength }` is recorded in metadata.
   *
   * @param locator - Target input element locator.
   * @param value - Value to set in the element.
   * @param options - Optional fill and UI context options.
   */
  fill(
    locator: Locator,
    value: string,
    options?: UIFillOptions
  ): Promise<void> {
    return this.executeLocatorAction(
      'fill',
      locator,
      options,
      (native) =>
        native !== undefined
          ? locator.fill(value, native)
          : locator.fill(value),
      { valueLength: value.length }
    );
  }

  /**
   * Clears the target input, textarea, or contenteditable element.
   *
   * @param locator - Target input element locator.
   * @param options - Optional clear and UI context options.
   */
  clear(locator: Locator, options?: UIClearOptions): Promise<void> {
    return this.executeLocatorAction('clear', locator, options, (native) =>
      native !== undefined ? locator.clear(native) : locator.clear()
    );
  }

  /**
   * Types text character-by-character into the target element using `locator.pressSequentially()`.
   * Never logs the raw input text; only `{ valueLength }` is recorded in metadata.
   *
   * @param locator - Target element locator.
   * @param text - Text characters to send sequentially.
   * @param options - Optional keystroke delay and UI context options.
   */
  type(
    locator: Locator,
    text: string,
    options?: UIPressSequentiallyOptions
  ): Promise<void> {
    return this.executeSequentialTyping('type', locator, text, options);
  }

  /**
   * Focuses the target element and sends `keydown`, `keypress`/`input`, and `keyup` events per character.
   * Never logs the raw input text; only `{ valueLength }` is recorded in metadata.
   *
   * @param locator - Target element locator.
   * @param text - Text characters to send sequentially.
   * @param options - Optional keystroke delay and UI context options.
   */
  pressSequentially(
    locator: Locator,
    text: string,
    options?: UIPressSequentiallyOptions
  ): Promise<void> {
    return this.executeSequentialTyping(
      'pressSequentially',
      locator,
      text,
      options
    );
  }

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
  ): Promise<void> {
    return this.executeLocatorAction(
      'press',
      locator,
      options,
      (native) =>
        native !== undefined
          ? locator.press(key, native)
          : locator.press(key),
      { key: maskStringSecrets(key) }
    );
  }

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
  ): Promise<string[]> {
    const optionCount = Array.isArray(values)
      ? values.length
      : values === null
        ? 0
        : 1;

    return this.executeLocatorAction(
      'selectOption',
      locator,
      options,
      (native) =>
        native !== undefined
          ? locator.selectOption(values, native)
          : locator.selectOption(values),
      { optionCount }
    );
  }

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
  ): Promise<string[]> {
    return this.selectOption(locator, values, options);
  }

  /**
   * Ensures the target checkbox or radio input is checked.
   *
   * @param locator - Target checkbox or radio locator.
   * @param options - Optional check and UI context options.
   */
  check(locator: Locator, options?: UICheckOptions): Promise<void> {
    return this.executeLocatorAction('check', locator, options, (native) =>
      native !== undefined ? locator.check(native) : locator.check()
    );
  }

  /**
   * Ensures the target checkbox or radio input is unchecked.
   *
   * @param locator - Target checkbox or radio locator.
   * @param options - Optional uncheck and UI context options.
   */
  uncheck(locator: Locator, options?: UIUncheckOptions): Promise<void> {
    return this.executeLocatorAction('uncheck', locator, options, (native) =>
      native !== undefined ? locator.uncheck(native) : locator.uncheck()
    );
  }

  /**
   * Moves the pointer over the target element.
   *
   * @param locator - Target element locator.
   * @param options - Optional hover and UI context options.
   */
  hover(locator: Locator, options?: UIHoverOptions): Promise<void> {
    return this.executeLocatorAction('hover', locator, options, (native) =>
      native !== undefined ? locator.hover(native) : locator.hover()
    );
  }

  /**
   * Focuses the target element.
   *
   * @param locator - Target element locator.
   * @param options - Optional focus and UI context options.
   */
  focus(locator: Locator, options?: UIFocusOptions): Promise<void> {
    return this.executeLocatorAction('focus', locator, options, (native) =>
      native !== undefined ? locator.focus(native) : locator.focus()
    );
  }

  /**
   * Scrolls the target element into view if needed.
   *
   * @param locator - Target element locator.
   * @param options - Optional scroll and UI context options.
   */
  scrollIntoView(
    locator: Locator,
    options?: UIScrollIntoViewOptions
  ): Promise<void> {
    return this.executeLocatorAction(
      'scrollIntoView',
      locator,
      options,
      (native) =>
        native !== undefined
          ? locator.scrollIntoViewIfNeeded(native)
          : locator.scrollIntoViewIfNeeded()
    );
  }

  /**
   * Reads text from the target element using `textContent()` or `innerText()` with optional trimming.
   *
   * @param locator - Target element locator.
   * @param options - Optional text extraction, trimming, and UI context options.
   * @returns Resolved element text string (`''` when `textContent()` returns `null`).
   */
  getText(locator: Locator, options?: UIGetTextOptions): Promise<string> {
    const { stepMeta, nativeOptions } = splitStepOptions(options, [
      'useInnerText',
      'trim',
    ]);
    const targetLabel = resolveLocatorLabel(locator, stepMeta.description);
    const useInnerText = options?.useInnerText === true;
    const shouldTrim = options?.trim === true;

    return this.executeStep({
      actionName: 'getText',
      targetLabel,
      stepMeta,
      metadata: {
        useInnerText,
        trim: shouldTrim,
        ...extractTimeoutMetadata(nativeOptions),
      },
      operation: async () => {
        const rawText = useInnerText
          ? await (nativeOptions !== undefined
              ? locator.innerText(nativeOptions)
              : locator.innerText())
          : await (nativeOptions !== undefined
              ? locator.textContent(nativeOptions)
              : locator.textContent());
        const normalizedText = rawText ?? '';
        return shouldTrim ? normalizedText.trim() : normalizedText;
      },
    });
  }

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
  ): Promise<string> {
    return this.executeLocatorAction(
      'getInputValue',
      locator,
      options,
      (native) =>
        native !== undefined
          ? locator.inputValue(native)
          : locator.inputValue()
    );
  }

  /**
   * Reads an attribute value from the target element.
   *
   * @param locator - Target element locator.
   * @param attributeName - Name of the HTML attribute to retrieve.
   * @param options - Optional attribute lookup and UI context options.
   * @returns Attribute value string, or `null` if the attribute is absent.
   * @throws {ScriptError} With code {@link ScriptErrorCode.INVALID_TEST_DATA} if `attributeName` is blank.
   */
  getAttribute(
    locator: Locator,
    attributeName: string,
    options?: UIGetAttributeOptions
  ): Promise<string | null> {
    const { stepMeta, nativeOptions } = splitStepOptions(options);
    const targetLabel = resolveLocatorLabel(locator, stepMeta.description);
    const trimmedName =
      typeof attributeName === 'string' ? attributeName.trim() : '';

    return this.executeStep({
      actionName: 'getAttribute',
      targetLabel,
      stepMeta,
      metadata: {
        attributeName:
          trimmedName !== '' ? maskStringSecrets(trimmedName) : '<empty>',
        ...extractTimeoutMetadata(nativeOptions),
      },
      operation: async () => {
        if (trimmedName === '') {
          throw new ScriptError('Attribute name must be a non-empty string.', {
            code: ScriptErrorCode.INVALID_TEST_DATA,
            context: { action: 'getAttribute', target: targetLabel },
            reproductionSteps: [...this.stepHistory],
          });
        }

        return nativeOptions !== undefined
          ? locator.getAttribute(attributeName, nativeOptions)
          : locator.getAttribute(attributeName);
      },
    });
  }

  /**
   * Checks whether the target element is currently visible.
   *
   * @param locator - Target element locator.
   * @param options - Optional visibility check and UI context options.
   * @returns `true` if the element is visible.
   */
  isVisible(locator: Locator, options?: UIIsVisibleOptions): Promise<boolean> {
    return this.executeLocatorAction('isVisible', locator, options, (native) =>
      native !== undefined ? locator.isVisible(native) : locator.isVisible()
    );
  }

  /**
   * Checks whether the target element is currently enabled.
   *
   * @param locator - Target element locator.
   * @param options - Optional enabled check and UI context options.
   * @returns `true` if the element is enabled.
   */
  isEnabled(locator: Locator, options?: UIIsEnabledOptions): Promise<boolean> {
    return this.executeLocatorAction('isEnabled', locator, options, (native) =>
      native !== undefined ? locator.isEnabled(native) : locator.isEnabled()
    );
  }

  /**
   * Checks whether the target checkbox or radio element is currently checked.
   *
   * @param locator - Target checkbox or radio locator.
   * @param options - Optional checked state check and UI context options.
   * @returns `true` if the element is checked.
   */
  isChecked(locator: Locator, options?: UIIsCheckedOptions): Promise<boolean> {
    return this.executeLocatorAction('isChecked', locator, options, (native) =>
      native !== undefined ? locator.isChecked(native) : locator.isChecked()
    );
  }

  /**
   * Waits until the target element satisfies the specified DOM/visibility state.
   *
   * @param locator - Target element locator.
   * @param options - Optional state, timeout, and UI context options.
   */
  waitFor(locator: Locator, options?: UIWaitForOptions): Promise<void> {
    return this.executeLocatorAction(
      'waitFor',
      locator,
      options,
      (native) =>
        native !== undefined ? locator.waitFor(native) : locator.waitFor(),
      options?.state !== undefined ? { state: options.state } : undefined
    );
  }

  /**
   * Waits until the target element becomes visible (`state: 'visible'`).
   *
   * @param locator - Target element locator.
   * @param options - Optional timeout, signal, and UI context options.
   */
  waitForVisible(locator: Locator, options?: UIWaitStateOptions): Promise<void> {
    return this.waitForState(locator, 'visible', 'waitForVisible', options);
  }

  /**
   * Waits until the target element becomes hidden (`state: 'hidden'`).
   *
   * @param locator - Target element locator.
   * @param options - Optional timeout, signal, and UI context options.
   */
  waitForHidden(locator: Locator, options?: UIWaitStateOptions): Promise<void> {
    return this.waitForState(locator, 'hidden', 'waitForHidden', options);
  }

  /**
   * Waits until the target element is attached to the DOM (`state: 'attached'`).
   *
   * @param locator - Target element locator.
   * @param options - Optional timeout, signal, and UI context options.
   */
  waitForAttached(
    locator: Locator,
    options?: UIWaitStateOptions
  ): Promise<void> {
    return this.waitForState(locator, 'attached', 'waitForAttached', options);
  }

  /**
   * Waits until the target element is detached from the DOM (`state: 'detached'`).
   *
   * @param locator - Target element locator.
   * @param options - Optional timeout, signal, and UI context options.
   */
  waitForDetached(
    locator: Locator,
    options?: UIWaitStateOptions
  ): Promise<void> {
    return this.waitForState(locator, 'detached', 'waitForDetached', options);
  }

  // ---------------------------------------------------------------------------
  // Advanced interactions
  // ---------------------------------------------------------------------------

  /**
   * Right-clicks (context-clicks) the target element.
   *
   * @param locator - Target element locator.
   * @param options - Optional click (without `button`) and UI context options.
   */
  rightClick(locator: Locator, options?: UIRightClickOptions): Promise<void> {
    return this.executeLocatorAction('rightClick', locator, options, (native) =>
      locator.click({ ...native, button: 'right' })
    );
  }

  /**
   * Drags the source element and drops it onto the target element.
   *
   * @param source - Element to drag.
   * @param target - Element to drop onto.
   * @param options - Optional drag and UI context options.
   */
  dragTo(
    source: Locator,
    target: Locator,
    options?: UIDragToOptions
  ): Promise<void> {
    return this.executeLocatorAction(
      'dragTo',
      source,
      options,
      (native) =>
        native !== undefined
          ? source.dragTo(target, native)
          : source.dragTo(target),
      { dropTarget: resolveLocatorLabel(target) }
    );
  }

  /**
   * Sets the files of an `<input type="file">`. Only file base names and the count are logged.
   *
   * @param locator - Target file input locator.
   * @param files - Path(s) or in-memory payload(s); `[]` clears the selection.
   * @param options - Optional upload and UI context options.
   */
  uploadFiles(
    locator: Locator,
    files: UIUploadFiles,
    options?: UIUploadFilesOptions
  ): Promise<void> {
    return this.executeLocatorAction(
      'uploadFiles',
      locator,
      options,
      (native) =>
        native !== undefined
          ? locator.setInputFiles(files, native)
          : locator.setInputFiles(files),
      describeUploadFiles(files)
    );
  }

  /**
   * Clicks the trigger element and waits for the download it starts.
   *
   * @param trigger - Element whose click starts the download.
   * @param options - Optional timeout, `saveAs` path and UI context options.
   * @returns The Playwright `Download` (already saved when `saveAs` is set).
   */
  download(trigger: Locator, options?: UIDownloadOptions): Promise<Download> {
    const { stepMeta } = splitStepOptions(options);
    const timeoutOpt =
      options?.timeout !== undefined ? { timeout: options.timeout } : {};

    return this.executeStep({
      actionName: 'download',
      targetLabel: resolveLocatorLabel(trigger, stepMeta.description),
      stepMeta,
      metadata: {
        ...timeoutOpt,
        ...(options?.saveAs !== undefined
          ? { saveAs: path.basename(options.saveAs) }
          : {}),
      },
      operation: async () => {
        const [download] = await Promise.all([
          this.page.waitForEvent('download', timeoutOpt),
          trigger.click(timeoutOpt),
        ]);
        if (options?.saveAs !== undefined) {
          await download.saveAs(options.saveAs);
        }
        this.logger.debug('Download received', {
          metadata: {
            suggestedFilename: maskStringSecrets(download.suggestedFilename()),
          },
        });
        return download;
      },
    });
  }

  /**
   * Clicks the trigger element and accepts or dismisses the `alert`/`confirm`/`prompt` it opens.
   *
   * @param trigger - Element whose click opens the dialog.
   * @param options - Optional action (`accept` default), prompt text, timeout and UI context options.
   * @returns The dialog type and (secret-masked) message.
   * @throws {ScriptError} With code {@link ScriptErrorCode.ACTION_EXECUTION_FAILED} when no dialog appears.
   */
  handleDialog(
    trigger: Locator,
    options?: UIDialogOptions
  ): Promise<UIDialogResult> {
    const { stepMeta } = splitStepOptions(options);
    const action = options?.action ?? 'accept';
    const timeoutMs = options?.timeout ?? DEFAULT_EVENT_TIMEOUT_MS;
    const targetLabel = resolveLocatorLabel(trigger, stepMeta.description);

    return this.executeStep({
      actionName: 'handleDialog',
      targetLabel,
      stepMeta,
      metadata: {
        dialogAction: action,
        timeout: timeoutMs,
        ...(options?.promptText !== undefined
          ? { promptTextLength: options.promptText.length }
          : {}),
      },
      operation: async () => {
        let onDialog: ((dialog: Dialog) => void) | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const dialogHandled = new Promise<UIDialogResult>((resolve, reject) => {
          onDialog = (dialog: Dialog): void => {
            const result: UIDialogResult = {
              type: dialog.type(),
              message: maskStringSecrets(dialog.message()),
            };
            const settle =
              action === 'dismiss'
                ? dialog.dismiss()
                : dialog.accept(options?.promptText);
            settle.then(() => resolve(result), reject);
          };
          timer = setTimeout(() => {
            reject(
              new ScriptError(
                `No dialog appeared within ${timeoutMs}ms after clicking ${targetLabel}.`,
                {
                  code: ScriptErrorCode.ACTION_EXECUTION_FAILED,
                  context: { action: 'handleDialog', target: targetLabel },
                  reproductionSteps: [...this.stepHistory],
                }
              )
            );
          }, timeoutMs);
          this.page.once('dialog', onDialog);
        });

        try {
          const [result] = await Promise.all([
            dialogHandled,
            trigger.click({ timeout: timeoutMs }),
          ]);
          return result;
        } finally {
          clearTimeout(timer);
          if (onDialog !== undefined) {
            this.page.off('dialog', onDialog);
          }
        }
      },
    });
  }

  /**
   * Clicks the trigger element and waits for the new tab/window it opens.
   *
   * @param trigger - Element whose click opens the popup.
   * @param options - Optional timeout, load state and UI context options.
   * @returns The popup `Page`; wrap it with {@link forPage} to keep using framework actions.
   */
  clickAndWaitForPopup(
    trigger: Locator,
    options?: UIPopupOptions
  ): Promise<Page> {
    const { stepMeta } = splitStepOptions(options);
    const timeoutOpt =
      options?.timeout !== undefined ? { timeout: options.timeout } : {};
    const waitUntil = options?.waitUntil ?? 'load';

    return this.executeStep({
      actionName: 'clickAndWaitForPopup',
      targetLabel: resolveLocatorLabel(trigger, stepMeta.description),
      stepMeta,
      isNavigation: true,
      metadata: { waitUntil, ...timeoutOpt },
      operation: async () => {
        const [popup] = await Promise.all([
          this.page.waitForEvent('popup', timeoutOpt),
          trigger.click(timeoutOpt),
        ]);
        await popup.waitForLoadState(waitUntil, timeoutOpt);
        return popup;
      },
    });
  }

  /**
   * Returns a `FrameLocator` for an iframe. Locators created from it work with every wrapper method.
   *
   * @param selector - CSS selector of the `<iframe>` element.
   */
  frame(selector: string): FrameLocator {
    return this.page.frameLocator(selector);
  }

  /**
   * Creates a wrapper bound to another page (e.g. a popup) sharing this wrapper's logger and test info.
   *
   * @param page - The page the new wrapper should drive.
   */
  forPage(page: Page): UIActions {
    return new UIActions({ ...this.constructionOptions, page });
  }

  // ---------------------------------------------------------------------------
  // Assertions: auto-retrying Playwright `expect`, logged and reported like actions.
  // Failures are classified as FeatureBugError (ASSERTION_FAILED).
  // ---------------------------------------------------------------------------

  /** Asserts the element is visible. */
  expectVisible(locator: Locator, options?: UIExpectOptions): Promise<void> {
    return this.executeAssertion('expectVisible', locator, options, {}, (t) =>
      expect(locator).toBeVisible(t)
    );
  }

  /** Asserts the element is hidden or absent. */
  expectHidden(locator: Locator, options?: UIExpectOptions): Promise<void> {
    return this.executeAssertion('expectHidden', locator, options, {}, (t) =>
      expect(locator).toBeHidden(t)
    );
  }

  /** Asserts the element's full text matches. */
  expectText(
    locator: Locator,
    expected: UIExpectedText,
    options?: UIExpectTextOptions
  ): Promise<void> {
    return this.executeAssertion(
      'expectText',
      locator,
      options,
      { expected: describeExpected(expected) },
      (t) =>
        expect(locator).toHaveText(
          typeof expected === 'string' || expected instanceof RegExp
            ? expected
            : [...expected],
          { ...t, ...textMatchOptions(options) }
        )
    );
  }

  /** Asserts the element's text contains the expected value. */
  expectContainsText(
    locator: Locator,
    expected: UIExpectedText,
    options?: UIExpectTextOptions
  ): Promise<void> {
    return this.executeAssertion(
      'expectContainsText',
      locator,
      options,
      { expected: describeExpected(expected) },
      (t) =>
        expect(locator).toContainText(
          typeof expected === 'string' || expected instanceof RegExp
            ? expected
            : [...expected],
          { ...t, ...textMatchOptions(options) }
        )
    );
  }

  /** Asserts the form control's value. Only the expected value's length is logged. */
  expectValue(
    locator: Locator,
    expected: string | RegExp,
    options?: UIExpectOptions
  ): Promise<void> {
    return this.executeAssertion(
      'expectValue',
      locator,
      options,
      typeof expected === 'string'
        ? { expectedLength: expected.length }
        : { expectedPattern: true },
      (t) => expect(locator).toHaveValue(expected, t)
    );
  }

  /** Asserts the number of elements matched by the locator. */
  expectCount(
    locator: Locator,
    count: number,
    options?: UIExpectOptions
  ): Promise<void> {
    return this.executeAssertion(
      'expectCount',
      locator,
      options,
      { expected: count },
      (t) => expect(locator).toHaveCount(count, t)
    );
  }

  /** Asserts the element is enabled. */
  expectEnabled(locator: Locator, options?: UIExpectOptions): Promise<void> {
    return this.executeAssertion('expectEnabled', locator, options, {}, (t) =>
      expect(locator).toBeEnabled(t)
    );
  }

  /** Asserts the element is disabled. */
  expectDisabled(locator: Locator, options?: UIExpectOptions): Promise<void> {
    return this.executeAssertion('expectDisabled', locator, options, {}, (t) =>
      expect(locator).toBeDisabled(t)
    );
  }

  /** Asserts a checkbox/radio is checked (`checked: true`, default) or unchecked (`checked: false`). */
  expectChecked(
    locator: Locator,
    options?: UIExpectOptions & { readonly checked?: boolean }
  ): Promise<void> {
    const checked = options?.checked ?? true;
    return this.executeAssertion(
      'expectChecked',
      locator,
      options,
      { expected: checked },
      (t) => expect(locator).toBeChecked({ ...t, checked })
    );
  }

  /** Asserts the element has the attribute with the expected value. */
  expectAttribute(
    locator: Locator,
    name: string,
    expected: string | RegExp,
    options?: UIExpectOptions
  ): Promise<void> {
    return this.executeAssertion(
      'expectAttribute',
      locator,
      options,
      {
        attributeName: maskStringSecrets(name),
        expected: describeExpected(expected),
      },
      (t) => expect(locator).toHaveAttribute(name, expected, t)
    );
  }

  /** Asserts the page URL. */
  expectUrl(expected: string | RegExp, options?: UIExpectOptions): Promise<void> {
    const safeExpected =
      typeof expected === 'string' ? sanitizeUrl(expected) : String(expected);
    return this.executeAssertion(
      'expectUrl',
      safeExpected,
      options,
      { expected: safeExpected },
      (t) => expect(this.page).toHaveURL(expected, t)
    );
  }

  /** Asserts the page title. */
  expectTitle(
    expected: string | RegExp,
    options?: UIExpectOptions
  ): Promise<void> {
    const safeExpected = describeExpected(expected) as string;
    return this.executeAssertion(
      'expectTitle',
      safeExpected,
      options,
      { expected: safeExpected },
      (t) => expect(this.page).toHaveTitle(expected, t)
    );
  }

  /**
   * Returns a read-only defensive copy of recorded UI step labels for failure reproduction.
   *
   * @returns Read-only shallow copy of recent step labels.
   */
  getStepHistory(): readonly string[] {
    return [...this.stepHistory];
  }

  private executeSequentialTyping(
    actionName: 'type' | 'pressSequentially',
    locator: Locator,
    text: string,
    options?: UIPressSequentiallyOptions
  ): Promise<void> {
    return this.executeLocatorAction(
      actionName,
      locator,
      options,
      (native) =>
        native !== undefined
          ? locator.pressSequentially(text, native)
          : locator.pressSequentially(text),
      { valueLength: text.length }
    );
  }

  private waitForState(
    locator: Locator,
    state: LocatorWaitState,
    actionName:
      | 'waitForVisible'
      | 'waitForHidden'
      | 'waitForAttached'
      | 'waitForDetached',
    options?: UIWaitStateOptions
  ): Promise<void> {
    return this.executeLocatorAction(
      actionName,
      locator,
      options,
      (native) => locator.waitFor({ ...native, state }),
      { state }
    );
  }

  private executeLocatorAction<TOptions extends UIActionContext, TResult>(
    actionName: string,
    locator: Locator,
    options: TOptions | undefined,
    operation: (
      nativeOptions: Omit<TOptions, keyof UIActionContext> | undefined
    ) => Promise<TResult>,
    extraMetadata?: Readonly<Record<string, unknown>>
  ): Promise<TResult> {
    const { stepMeta, nativeOptions } = splitStepOptions(options);
    const targetLabel = resolveLocatorLabel(locator, stepMeta.description);

    return this.executeStep({
      actionName,
      targetLabel,
      stepMeta,
      metadata: {
        ...(extraMetadata ?? {}),
        ...extractTimeoutMetadata(nativeOptions),
      },
      operation: () => operation(nativeOptions),
    });
  }

  /**
   * Runs a Playwright `expect` assertion through {@link executeStep} so it is logged, shown as a
   * report step, classified (assertion failures -> FeatureBugError) and evidenced like any action.
   *
   * @param target - Locator under test, or a label for page-level assertions.
   */
  private executeAssertion(
    actionName: string,
    target: Locator | string,
    options: UIExpectOptions | undefined,
    metadata: Readonly<Record<string, unknown>>,
    assertion: (timeoutOption: { timeout?: number }) => Promise<void>
  ): Promise<void> {
    const { stepMeta } = splitStepOptions(options);
    const timeoutOption =
      options?.timeout !== undefined ? { timeout: options.timeout } : {};
    const targetLabel =
      typeof target === 'string'
        ? resolvePageTargetLabel(stepMeta.description, target)
        : resolveLocatorLabel(target, stepMeta.description);

    return this.executeStep({
      actionName,
      targetLabel,
      stepMeta,
      metadata: { ...metadata, ...timeoutOption },
      operation: () => assertion(timeoutOption),
    });
  }

  private recordStep(stepLabel: string): void {
    if (this.stepHistory.length >= this.maxStepHistory) {
      this.stepHistory.shift();
    }
    this.stepHistory.push(stepLabel);
  }

  private async executeStep<T>(params: ExecuteStepParams<T>): Promise<T> {
    const { actionName, targetLabel, stepMeta, isNavigation, operation } =
      params;

    const customStepName = stepMeta.stepName?.trim();
    const stepLabel = maskStringSecrets(
      customStepName !== undefined && customStepName !== ''
        ? customStepName
        : `${actionName}: ${targetLabel}`
    );

    this.recordStep(stepLabel);

    const safeDescription = stepMeta.description?.trim();
    const context = sanitizeRecord({
      action: actionName,
      target: targetLabel,
      step: stepLabel,
      ...(safeDescription !== undefined && safeDescription !== ''
        ? { description: maskStringSecrets(safeDescription) }
        : {}),
      ...(params.metadata ?? {}),
    });

    this.logger.debug(`Starting ${stepLabel}`, {
      metadata: context,
    });

    const startTime = performance.now();

    try {
      const result = isInsidePlaywrightTest()
        ? await test.step(stepLabel, async () => operation())
        : await operation();

      const durationMs = Math.round(performance.now() - startTime);
      this.logger.info(`Completed ${stepLabel}`, {
        durationMs,
        metadata: context,
      });

      return result;
    } catch (rawError: unknown) {
      const durationMs = Math.round(performance.now() - startTime);
      const reproductionSteps = [...this.stepHistory];
      const details = sanitizeRecord({
        ...context,
        durationMs,
      });

      let classifiedError = classifyError(rawError, {
        context,
        reproductionSteps,
        details,
      });

      if (
        isNavigation === true &&
        isScriptError(classifiedError) &&
        classifiedError.code === ScriptErrorCode.LOCATOR_TIMEOUT
      ) {
        classifiedError = new ScriptError(classifiedError.message, {
          code: ScriptErrorCode.NAVIGATION_TIMEOUT,
          ...(classifiedError.cause !== undefined
            ? { cause: classifiedError.cause }
            : {}),
          context: classifiedError.context,
          reproductionSteps: classifiedError.reproductionSteps,
          details: classifiedError.details,
          timestamp: classifiedError.timestamp,
        });
      }

      this.logger.error(`Failed ${stepLabel}: ${classifiedError.message}`, {
        durationMs,
        metadata: {
          ...context,
          errorCategory: classifiedError.category,
          errorCode: classifiedError.code,
        },
      });

      if (
        this.testInfo !== undefined &&
        stepMeta.suppressFailureArtifacts !== true
      ) {
        await attachFailureArtifacts(this.testInfo, {
          page: this.page,
          error: classifiedError,
          logger: this.logger,
          reproductionContext: context,
          reproductionSteps,
        });
      }

      throw classifiedError;
    }
  }
}

/**
 * Factory function creating a configured {@link UIActions} instance.
 *
 * @param options - Page instance, logger, optional `TestInfo`, config, and step history cap.
 * @returns Newly constructed {@link UIActions} instance.
 * @throws {ScriptError} With code {@link ScriptErrorCode.CONFIG_INVALID} when constructor options are invalid.
 */
export function createUIActions(options: UIActionsOptions): UIActions {
  return new UIActions(options);
}
