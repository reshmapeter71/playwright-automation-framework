import type { Locator } from '@playwright/test';
import type { AuthCredentials } from '@utils/index';
import { BasePage } from './basePage';

/**
 * Page Object for the sign-in page (`/login`).
 */
export class LoginPage extends BasePage {
  protected readonly path = '/login';

  /** Username text field. */
  get usernameInput(): Locator {
    return this.byTestId('username-input');
  }

  /** Password text field. */
  get passwordInput(): Locator {
    return this.byTestId('password-input');
  }

  /** "Remember me" checkbox. */
  get rememberMeCheckbox(): Locator {
    return this.byTestId('remember-me');
  }

  /** Submit button. */
  get submitButton(): Locator {
    return this.byTestId('login-button');
  }

  /** Inline validation / authentication error banner. */
  get errorBanner(): Locator {
    return this.byTestId('login-error');
  }

  protected readyMarker(): Locator {
    return this.submitButton;
  }

  /**
   * Fills the form and submits it. Does not wait for any particular outcome, so it can be used
   * for both positive and negative scenarios.
   *
   * @param credentials - Username and password to submit.
   * @param options - Set `rememberMe` to tick the "Remember me" checkbox first.
   */
  async loginAs(
    credentials: Pick<AuthCredentials, 'username' | 'password'>,
    options: { readonly rememberMe?: boolean } = {}
  ): Promise<void> {
    await this.ui.fill(this.usernameInput, credentials.username, {
      description: 'Enter username',
    });
    // `ui.fill` never logs the typed value (only its length), so the password never reaches logs.
    await this.ui.fill(this.passwordInput, credentials.password, {
      description: 'Enter password',
    });
    if (options.rememberMe === true) {
      await this.ui.check(this.rememberMeCheckbox, { description: 'Tick "Remember me"' });
    }
    await this.ui.click(this.submitButton, { description: 'Submit sign-in form' });
  }

  /**
   * Waits for the error banner and returns its text.
   */
  async getErrorMessage(): Promise<string> {
    await this.ui.waitForVisible(this.errorBanner, { description: 'Login error is shown' });
    return this.ui.getText(this.errorBanner);
  }
}
