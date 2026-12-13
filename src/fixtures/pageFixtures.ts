import { DashboardPage, LoginPage } from '@pages/index';
import { test as frameworkTest } from './frameworkFixtures';

/**
 * Page Object fixtures, each constructed lazily from the shared `ui` fixture.
 *
 * To add a page: create the class in `src/pages/`, export it from `src/pages/index.ts`,
 * then add one line here. Tests then simply destructure it: `async ({ loginPage }) => { ... }`.
 */
export interface PageObjectFixtures {
  /** Sign-in page (`/login`). */
  readonly loginPage: LoginPage;
  /** Authenticated dashboard (`/dashboard`). */
  readonly dashboardPage: DashboardPage;
}

/**
 * Framework `test` extended with Page Object fixtures.
 * Use it from `@fixtures/test`.
 */
export const test = frameworkTest.extend<PageObjectFixtures>({
  loginPage: async ({ ui }, use) => {
    await use(new LoginPage(ui));
  },
  dashboardPage: async ({ ui }, use) => {
    await use(new DashboardPage(ui));
  },
});
