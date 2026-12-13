/**
 * Sample UI suite: authentication flows.
 *
 * Pattern to copy:
 *  1. Import `test` / `expect` from `@fixtures/test` (never from `@playwright/test`).
 *  2. Destructure the Page Objects you need (`loginPage`, `dashboardPage`).
 *  3. Drive the UI through Page Object methods, then assert with web-first `expect(locator)`.
 */
import { expect, test } from '@fixtures/test';
import { getAccounts } from '../data/testData';

const accounts = getAccounts();

test.describe('Login', { tag: ['@ui', '@smoke'] }, () => {
  test.beforeEach(async ({ loginPage }) => {
    await loginPage.open();
  });

  test('valid user lands on the dashboard', async ({ loginPage, dashboardPage, ui }) => {
    await loginPage.loginAs(accounts.validUser);

    await dashboardPage.waitUntilLoaded();
    await expect(dashboardPage.welcomeHeading).toHaveText(
      `Welcome, ${accounts.validUser.displayName}`
    );
    expect(await ui.getCurrentUrl()).toContain('/dashboard');
  });

  test('wrong password shows an error and stays on login', async ({ loginPage }) => {
    await loginPage.loginAs(accounts.invalidUser);

    expect(await loginPage.getErrorMessage()).toBe('Invalid username or password.');
    await expect(loginPage.submitButton).toBeVisible();
  });

  test('empty form shows a required-fields error', async ({ loginPage, ui }) => {
    await ui.click(loginPage.submitButton, { description: 'Submit empty form' });

    await expect(loginPage.errorBanner).toHaveText('Username and password are required.');
  });

  test('signing out returns to the login page', async ({ loginPage, dashboardPage }) => {
    await loginPage.loginAs(accounts.validUser, { rememberMe: true });
    await dashboardPage.waitUntilLoaded();

    await dashboardPage.logout();

    await loginPage.waitUntilLoaded();
    await expect(loginPage.usernameInput).toBeEmpty();
  });
});
