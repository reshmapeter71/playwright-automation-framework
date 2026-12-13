/**
 * Sample UI suite: dashboard features behind login.
 *
 * Shows: `beforeEach` login via Page Objects, `test.step` for readable reports,
 * select/check wrappers, and asserting lists with web-first assertions.
 */
import { expect, test } from '@fixtures/test';
import { getAccounts } from '../data/testData';

const { validUser } = getAccounts();

test.describe('Dashboard tasks', { tag: '@ui' }, () => {
  test.beforeEach(async ({ loginPage, dashboardPage }) => {
    await loginPage.open();
    await loginPage.loginAs(validUser);
    await dashboardPage.waitUntilLoaded();
  });

  test('adds tasks and updates the remaining counter', async ({ dashboardPage }) => {
    await test.step('Add two tasks', async () => {
      await dashboardPage.addTask('Write test plan');
      await dashboardPage.addTask('Review pull request');
    });

    await test.step('Verify list and counter', async () => {
      await expect(dashboardPage.taskItems).toHaveCount(2);
      expect(await dashboardPage.getTaskTitles()).toEqual([
        'Write test plan',
        'Review pull request',
      ]);
      await expect(dashboardPage.taskCounter).toHaveText('2 tasks remaining');
    });
  });

  test('completing a task decrements the counter', async ({ dashboardPage }) => {
    await dashboardPage.addTask('Triage bugs');
    await dashboardPage.addTask('Update docs');

    await dashboardPage.completeTask('Triage bugs');

    await expect(dashboardPage.taskCounter).toHaveText('1 task remaining');
    await expect(dashboardPage.taskItems.filter({ hasText: 'Triage bugs' })).toHaveClass(/done/);
  });

  test('blank task titles are ignored', async ({ dashboardPage }) => {
    await dashboardPage.addTask('   ');

    await expect(dashboardPage.taskItems).toHaveCount(0);
    await expect(dashboardPage.taskCounter).toHaveText('0 tasks remaining');
  });

  test('theme selector applies the chosen theme', async ({ dashboardPage, page }) => {
    await dashboardPage.selectTheme('dark');

    await expect(dashboardPage.themeSelect).toHaveValue('dark');
    // Reading state for an assertion is fine; performing actions on `page` directly is not.
    await expect(page.locator('body')).toHaveAttribute('data-theme', 'dark');
  });
});
