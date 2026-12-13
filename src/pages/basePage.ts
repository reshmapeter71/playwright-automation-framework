import type { Locator, Page } from '@playwright/test';
import type { UIActions } from '@core/ui';

/**
 * Abstract base class for all Page Objects.
 *
 * Rules every Page Object follows:
 * - **Locators only, no raw actions.** Page Objects build `Locator`s from {@link page}, but every
 *   interaction (click, fill, read text, ...) goes through {@link ui} so it is logged, retried by
 *   Playwright's auto-waiting, and classified as `ScriptError` / `FeatureBugError` on failure.
 * - **No assertions.** Page Objects expose state (`getErrorMessage()`, `isLoaded()`), and tests
 *   decide what is correct with `expect(...)`. That keeps Page Objects reusable across scenarios.
 * - **Intent-revealing methods.** Expose business actions (`loginAs`) rather than mechanics.
 */
export abstract class BasePage {
  /** Relative path of the page, resolved against `baseURL` by {@link open}. */
  protected abstract readonly path: string;

  /**
   * @param ui - Framework UI action wrapper (inject the `ui` fixture).
   */
  constructor(protected readonly ui: UIActions) {}

  /** The underlying Playwright page, used **only** to build locators. */
  protected get page(): Page {
    return this.ui.page;
  }

  /** Shortcut for `page.getByTestId(...)` (attribute configured as `data-testid`). */
  protected byTestId(testId: string): Locator {
    return this.page.getByTestId(testId);
  }

  /**
   * Navigates to this page's {@link path} and waits for its readiness marker.
   */
  async open(): Promise<void> {
    await this.ui.goto(this.path, { description: `Open ${this.constructor.name}` });
    await this.waitUntilLoaded();
  }

  /**
   * Waits until the page's key element is visible. Override {@link readyMarker} per page.
   */
  async waitUntilLoaded(): Promise<void> {
    await this.ui.waitForVisible(this.readyMarker(), {
      description: `${this.constructor.name} is loaded`,
    });
  }

  /** Returns `true` when the page's readiness marker is currently visible (no waiting). */
  async isLoaded(): Promise<boolean> {
    return this.ui.isVisible(this.readyMarker());
  }

  /** Current document title. */
  async getTitle(): Promise<string> {
    return this.ui.getPageTitle();
  }

  /** Locator that proves the page has rendered (e.g., its main heading or form). */
  protected abstract readyMarker(): Locator;
}
