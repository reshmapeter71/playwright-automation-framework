import { defineConfig, devices } from '@playwright/test';
import path from 'path';
import { getConfig, parseBoolean, parsePositiveInt } from './src/config/index';
import {
  ALLURE_RESULTS_DIR,
  getAllureCategories,
  getAllureEnvironmentInfo,
} from './src/core/reporting/allureConfig';

/**
 * Single validated source of truth for every runtime setting (URLs, workers, retries, timeouts).
 * `getConfig()` loads `.env` (if present), validates every variable, and fails fast with a clear
 * message on invalid values. See `src/config/envConfig.ts` and the README "Environment" section.
 */
const config = getConfig();
const { execution, timeouts } = config;

/**
 * Demo target application (`demo-app/server.mjs`) used by the sample suites.
 * Started automatically when BASE_URL points at localhost, unless START_DEMO_APP=false.
 * Set START_DEMO_APP=false and point BASE_URL / API_BASE_URL / WS_BASE_URL at your real
 * application to run against a real environment.
 */
const baseUrl = new URL(config.baseUrl);
const isLocalTarget = ['localhost', '127.0.0.1'].includes(baseUrl.hostname);
const startDemoApp = parseBoolean(
  process.env.START_DEMO_APP,
  isLocalTarget,
  'START_DEMO_APP'
);
const demoAppPort = baseUrl.port !== '' ? baseUrl.port : '3000';

/**
 * WebKit is the most resource-hungry engine (especially on Windows, where page creation can stall
 * under heavy parallel load). Its concurrency is capped at half the global workers by default;
 * override with WEBKIT_WORKERS.
 */
const webkitWorkers = Math.min(
  execution.workers,
  parsePositiveInt(
    process.env.WEBKIT_WORKERS,
    Math.max(1, Math.ceil(execution.workers / 2)),
    'WEBKIT_WORKERS'
  )
);

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: execution.isCI,
  retries: execution.retries,
  // Defaults to the available CPU cores (50% on CI); override with PW_WORKERS / WORKERS.
  workers: execution.workers,
  timeout: timeouts.testMs,
  expect: {
    timeout: timeouts.expectMs,
  },
  outputDir: 'test-results',
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
    [
      'allure-playwright',
      {
        resultsDir: ALLURE_RESULTS_DIR,
        detail: true,
        suiteTitle: true,
        environmentInfo: getAllureEnvironmentInfo(),
        categories: getAllureCategories(),
      },
    ],
  ],
  use: {
    baseURL: config.baseUrl,
    headless: execution.headless,
    testIdAttribute: 'data-testid',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: timeouts.actionMs,
    navigationTimeout: timeouts.navigationMs,
  },
  ...(startDemoApp
    ? {
        webServer: {
          command: `node "${path.join('demo-app', 'server.mjs')}" --port ${demoAppPort}`,
          url: `${baseUrl.origin}/api/health`,
          reuseExistingServer: !execution.isCI,
          timeout: 30_000,
          stdout: 'ignore' as const,
          stderr: 'pipe' as const,
        },
      }
    : {}),
  projects: [
    {
      name: 'chromium',
      testDir: './tests/ui',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'firefox',
      testDir: './tests/ui',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      testDir: './tests/ui',
      workers: webkitWorkers,
      use: { ...devices['Desktop Safari'] },
    },
    {
      name: 'api',
      testDir: './tests/api',
      use: {
        baseURL: config.apiBaseUrl,
        screenshot: 'off',
        video: 'off',
      },
    },
    {
      name: 'websockets',
      testDir: './tests/websockets',
      use: {
        trace: 'off',
        screenshot: 'off',
        video: 'off',
      },
    },
    {
      name: 'unit',
      testDir: './tests/unit',
      // Unit tests that need a browser (UIActions) run headless Chromium against page.setContent().
      use: {
        ...devices['Desktop Chrome'],
        trace: 'off',
        screenshot: 'off',
        video: 'off',
      },
    },
  ],
});
