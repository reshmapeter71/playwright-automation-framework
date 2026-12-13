/**
 * Single import point for test files:
 *
 * ```ts
 * import { test, expect } from '@fixtures/test';
 * ```
 *
 * `test` includes every framework fixture (`ui`, `api`, `ws`, `createWs`, `logger`, `cleanup`,
 * `authProvider`, `runtimeConfig`) plus the Page Object fixtures (`loginPage`, `dashboardPage`).
 */
export { expect } from './frameworkFixtures';
export { test } from './pageFixtures';
export type { AttachmentState } from './frameworkFixtures';
export type { PageObjectFixtures } from './pageFixtures';
export type {
  FrameworkTestFixtures,
  FrameworkTestOptions,
  FrameworkWorkerFixtures,
  WebSocketFactory,
} from './fixture.types';
