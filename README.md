# Playwright TypeScript Automation Framework

> **Project Status: Phases 1–6 complete.** The framework, a bundled demo application, sample UI / API / WebSocket suites, and framework unit tests are all in place. Everything runs offline with `npm test`. See the [Implementation Roadmap](#implementation-roadmap-phases-16).

**New here? Do this:** [Set up](#getting-started--local-setup) → `npm test` → `npm run report:open` → copy a [template](#writing-tests-step-by-step-templates).

A scalable, maintainable, and QA-friendly test automation framework built with **Playwright** and **TypeScript**. It is structured to support:

- **Cross-Browser UI Testing** across `chromium`, `firefox`, and `webkit`
- **API Testing** via a dedicated `api` project
- **WebSocket Testing** via a dedicated `websockets` project
- **Framework Unit Testing** via a dedicated `unit` project

The architecture separates configuration, core error/logging/data infrastructure, reusable UI/API/WebSocket clients, Playwright fixtures, Page Objects, and test suites so QA engineers can write clean, reliable tests without duplicating boilerplate.

---

## Table of Contents

1. [Prerequisites](#prerequisites)
2. [Getting Started / Local Setup](#getting-started--local-setup)
3. [Running Tests](#running-tests)
4. [Writing Tests (Step-by-Step Templates)](#writing-tests-step-by-step-templates)
5. [The Demo Application](#the-demo-application)
6. [Environment Configuration (`.env`)](#environment-configuration-env)
7. [Repository Structure](#repository-structure)
8. [Framework Reference: Core Infrastructure](#framework-reference-core-infrastructure)
9. [Framework Reference: Clients, UI Wrappers & Fixtures](#framework-reference-clients-ui-wrappers--fixtures)
10. [Static Historical Reporting](#static-historical-reporting)
11. [Available Commands](#available-commands)
12. [Execution, Workers & Failure Artifacts](#execution-workers--failure-artifacts)
13. [Troubleshooting](#troubleshooting)
14. [Implementation Roadmap (Phases 1–6)](#implementation-roadmap-phases-16)

---

## Prerequisites

Ensure the following tools are installed on your machine before setting up the framework:

- **Node.js** (`v18+` / active LTS recommended; verified locally on **Node `v24.21.0`** with **npm `11.19.0`**)
- **Java 8+** (required by `allure-commandline` to generate static HTML reports and trend history; verified locally on **Java `1.8.0_271`**)
- **Git** (for cloning and version control; if initializing a local Git repository, `.gitignore` is already configured)
- **Playwright Browser Binaries** (`chromium`, `firefox`, `webkit` — installed in the setup steps below)

---

## Getting Started / Local Setup

Follow these steps to set up the repository locally:

### 1. Clone or Open the Repository

```bash
git clone <your-repository-url>
cd playwright-automation-framework
```

*(If you already have the folder locally, open a terminal in `playwright-automation-framework`.)*

### 2. Create Your Local `.env` File

Copy `.env.example` to `.env` and adjust the values for your target environment:

- **macOS / Linux (Bash):**
  ```bash
  cp .env.example .env
  ```
- **Windows (PowerShell):**
  ```powershell
  Copy-Item .env.example .env
  ```

> **Note:** `.env` is excluded by `.gitignore` so local URLs, credentials, and overrides are never committed to version control.

### 3. Install Dependencies

```bash
npm install
```

This installs all configured `devDependencies` from `package.json`, including `@playwright/test`, `allure-playwright`, `allure-js-commons`, `allure-commandline`, `typescript`, `dotenv`, `ws`, `@types/ws`, and `@types/node`.

### 4. Install Playwright Browsers

Install the three configured desktop browser engines (`chromium`, `firefox`, and `webkit`):

```bash
npx playwright install chromium firefox webkit
```

*(Or run `npx playwright install` to install all Playwright-managed browsers.)*

### 5. Verify TypeScript Setup

Run the TypeScript type checker to confirm the project compiles cleanly:

```bash
npm run typecheck
```

This runs `tsc --noEmit` across `src/**/*.ts`, `tests/**/*.ts`, and `playwright.config.ts`.

### 6. Run Everything Once

```bash
npm test
npm run report:open
```

No application is needed. The bundled [demo application](#the-demo-application) starts and stops automatically. You should see all tests pass (UI × 3 browsers, API, WebSocket, unit) and an Allure report open in your browser.

---

## Running Tests

All `npm test*` commands run the tests **and** regenerate the static report in `reports/index.html`.

| I want to run… | Command |
| :--- | :--- |
| Everything (all projects) | `npm test` |
| UI tests in all 3 browsers | `npm run test:ui` |
| UI tests in one browser | `npm run test:chromium` / `test:firefox` / `test:webkit` |
| API tests | `npm run test:api` |
| WebSocket tests | `npm run test:ws` |
| Framework unit tests | `npm run test:unit` |
| One file | `npm test -- tests/ui/login.spec.ts` |
| One test by name | `npm test -- -g "valid user lands on the dashboard"` |
| Tests with a tag | `npm test -- --grep @smoke` (tags used: `@ui`, `@api`, `@ws`, `@unit`, `@smoke`) |
| With a visible browser | `npm run test:chromium -- --headed` |
| Step-by-step debugging | `npm run test:chromium -- --debug` |
| Interactive UI mode | `npx playwright test --ui` |
| With N parallel workers | `PW_WORKERS=4 npm test` (PowerShell: `$env:PW_WORKERS=4; npm test`) |
| Without generating a report | `npm run test:raw` |

**Parallelism:** tests run fully in parallel. Workers default to half your logical CPU cores (2 on CI). Set `PW_WORKERS` in `.env` to tune it (see [Troubleshooting](#troubleshooting)).

**After a failure:** open `npm run report:open` (Allure) and look at the **Categories** tab. **Script Error** means fix the test; **Feature Bug** means the product misbehaved. Each failed test has a screenshot, video, trace, logs and reproduction steps attached. Open a trace with `npx playwright show-trace test-results/<test-folder>/trace.zip`.

---

## Writing Tests (Step-by-Step Templates)

### Golden Rules

1. **Import from `@fixtures/test`**, never from `@playwright/test`: `import { test, expect } from '@fixtures/test';`
2. **No raw Playwright actions** (`page.click()`, `locator.fill()`) in tests or Page Objects. Use Page Object methods or the `ui` fixture (`ui.click(locator)`), so every step is logged, retried and classified.
3. **Assert with web-first assertions.** Prefer the `ui.expect*` wrappers, such as `await ui.expectText(locator, 'Saved')`. They auto-wait like `expect(locator).toHaveText(...)`, and they also log the check, show it as a report step and attach evidence when it fails. Avoid `waitForTimeout`.
4. **Page Objects expose actions and state, and never assert.** Tests decide what is correct.
5. **Every test creates its own data** and registers cleanup right away with `cleanup.registerCleanup(...)`. Tests run in parallel, so never depend on another test's data or on global counts.
6. **Prefer user-facing locators:** `getByRole`, `getByLabel`, `getByTestId` (the `data-testid` attribute), not CSS chains.

### Template 1: UI Test (with a Page Object)

**Step 1: Create the Page Object** in `src/pages/checkoutPage.ts`:

```ts
import type { Locator } from '@playwright/test';
import { BasePage } from './basePage';

export class CheckoutPage extends BasePage {
  protected readonly path = '/checkout';

  get promoInput(): Locator { return this.byTestId('promo-input'); }
  get applyButton(): Locator { return this.page.getByRole('button', { name: 'Apply' }); }
  get totalLabel(): Locator { return this.byTestId('order-total'); }

  protected readyMarker(): Locator { return this.applyButton; }

  async applyPromo(code: string): Promise<void> {
    await this.ui.fill(this.promoInput, code, { description: 'Enter promo code' });
    await this.ui.click(this.applyButton, { description: 'Apply promo' });
  }
}
```

**Step 2: Export it** from `src/pages/index.ts`: `export { CheckoutPage } from './checkoutPage';`

**Step 3: Register a fixture** in `src/fixtures/pageFixtures.ts` (add to the interface and to `extend`):

```ts
checkoutPage: async ({ ui }, use) => { await use(new CheckoutPage(ui)); },
```

**Step 4: Write the test** in `tests/ui/checkout.spec.ts`:

```ts
import { expect, test } from '@fixtures/test';

test.describe('Checkout', { tag: '@ui' }, () => {
  test('promo code reduces the total', async ({ checkoutPage, ui }) => {
    await checkoutPage.open();

    await checkoutPage.applyPromo('SAVE10');

    await ui.expectText(checkoutPage.totalLabel, '$90.00');
  });
});
```

**Less common interactions** go through the `ui` wrapper as well:

```ts
await ui.rightClick(row);                                          // context menu
await ui.dragTo(card, doneColumn);                                 // drag & drop
await ui.uploadFiles(fileInput, 'tests/data/files/invoice.pdf');   // file upload
const file = await ui.download(exportButton, { saveAs: testInfo.outputPath('export.csv') });
const dialog = await ui.handleDialog(deleteButton, { action: 'accept' });  // confirm()/alert()/prompt()
const popup = ui.forPage(await ui.clickAndWaitForPopup(helpLink)); // new tab
await ui.click(ui.frame('#payment-iframe').getByRole('button', { name: 'Pay' }));  // iframe
```

Working examples: [tests/ui/login.spec.ts](tests/ui/login.spec.ts), [tests/ui/dashboard.spec.ts](tests/ui/dashboard.spec.ts), [src/pages/](src/pages/).

### Template 2: API Test

**Step 1: Describe the response contract** with a type and a type guard (e.g., in `tests/data/schemas.ts`):

```ts
import { isPlainObject } from '@utils/index';

export interface Order { readonly id: string; readonly status: 'open' | 'paid'; }

export function isOrder(value: unknown): value is Order {
  return isPlainObject(value) && typeof value.id === 'string' &&
    (value.status === 'open' || value.status === 'paid');
}
```

**Step 2: Write the test** in `tests/api/orders.spec.ts`:

```ts
import { expect, test } from '@fixtures/test';
import { isOrder } from '../data/schemas';

// Option A: log in with credentials (token fetched + cached + refreshed automatically)
test.use({
  authCredentials: { username: 'qa.user', password: process.env.TEST_PASSWORD ?? '' },
  authTokenEndpoint: '/auth/token',
});
// Option B: a fixed token
// test.use({ authProviderOption: new StaticTokenAuthProvider({ token: process.env.API_TOKEN ?? '' }) });

test.describe('Orders API', { tag: '@api' }, () => {
  test('creates an order', async ({ api, cleanup }) => {
    const created = await api.post('/orders', {
      data: { sku: 'ABC-1', qty: 2 },
      expectedStatus: 201,   // any other status -> FeatureBugError (UNEXPECTED_HTTP_STATUS)
      validator: isOrder,    // wrong shape     -> FeatureBugError (CONTRACT_MISMATCH)
    });
    cleanup.registerCleanup(async () => {
      await api.delete(`/orders/${created.data.id}`, { expectedStatus: [204, 404] });
    }, 'delete order');

    expect(created.data.status).toBe('open');
  });

  test('rejects an invalid quantity', async ({ api }) => {
    const response = await api.post('/orders', { data: { sku: 'ABC-1', qty: 0 }, expectedStatus: 400 });
    expect(response.data).toMatchObject({ error: 'validation_failed' });
  });
});
```

Key facts: endpoints are relative to `API_BASE_URL`. Without `expectedStatus`, any non-2xx status fails the test. Use `skipAuth: true` for public endpoints. Working example: [tests/api/users.spec.ts](tests/api/users.spec.ts).

### Template 3: WebSocket Test

```ts
import { expect, test } from '@fixtures/test';
import { isPlainObject } from '@utils/index';

const isType = (type: string) => (data: unknown) => isPlainObject(data) && data.type === type;

test.describe('Notifications socket', { tag: '@ws' }, () => {
  test('receives an ack for a subscription', async ({ ws }) => {
    await ws.connect('/ws');                                   // relative to WS_BASE_URL

    await ws.sendJson({ type: 'subscribe', channel: 'orders' });
    const ack = await ws.waitForMessage<{ type: string; channel: string }>({
      predicate: isType('subscribed'),
      timeoutMs: 5_000,
      description: 'subscription ack',
    });

    expect(ack.data.channel).toBe('orders');
  });                                                          // socket closed automatically
});
```

Key facts: messages that arrive before you call `waitForMessage` are buffered, so there are no races. Each match is consumed once, so waiting in a loop walks through a stream in order. Use `createWs()` for additional clients. Working example: [tests/websockets/realtime.spec.ts](tests/websockets/realtime.spec.ts).

### Template 4: Test Data

1. Add `tests/data/products.json` (and optionally `products.qa.json`, which is used automatically when `TEST_ENV=qa`).
2. Add a type guard to `tests/data/schemas.ts`.
3. Load it: `const products = loadEnvData<Products>('products', { validator: isProducts });`

A broken or missing file fails fast as a **Script Error** with the file path. See [tests/data/testData.ts](tests/data/testData.ts).

### Template 5: Framework Unit Test

Framework internals (wrappers, error classification, loaders) are tested in `tests/unit/` with plain `@playwright/test`. Examples: [tests/unit/errors.spec.ts](tests/unit/errors.spec.ts), [tests/unit/uiActions.spec.ts](tests/unit/uiActions.spec.ts), [tests/unit/dataLoader.spec.ts](tests/unit/dataLoader.spec.ts), [tests/unit/utils.spec.ts](tests/unit/utils.spec.ts).

---

## The Demo Application

[demo-app/server.mjs](demo-app/server.mjs) is a tiny local app that exists so the sample suites run anywhere, offline. Playwright's `webServer` starts it automatically on the `BASE_URL` port when `BASE_URL` points at `localhost`.

| Area | Endpoints |
| :--- | :--- |
| UI | `/login` (sign-in form), `/dashboard` (tasks, theme selector, sign-out) |
| REST API | `GET /api/health`, `POST /api/auth/token`, `GET/POST /api/users`, `GET/PUT/PATCH/DELETE /api/users/:id` (Bearer token required for `/users`) |
| WebSocket | `ws://localhost:3000/ws` with `welcome`, `ping`→`pong`, `echo`, `subscribe`→`subscribed` + `tick` stream, and `error` on invalid JSON |

Demo credentials: `qa.user` / `Passw0rd!` (in [tests/data/accounts.json](tests/data/accounts.json)). The API answers with or without the `/api` prefix, so it works whether or not you have created `.env`.

**Testing your real application:** set `BASE_URL`, `API_BASE_URL`, `WS_BASE_URL` and `START_DEMO_APP=false` in `.env`, then replace the sample Page Objects, data and specs with your own. You can delete `demo-app/` once you no longer need the examples.

---

## Environment Configuration (`.env`)

Both `playwright.config.ts` and the runtime config loader (`src/config/envConfig.ts`) load `.env` automatically using `dotenv`.

### Core Variables (Defined in `.env.example`)

| Variable | Default / `.env.example` | Consumed By | Description |
| :--- | :--- | :--- | :--- |
| `TEST_ENV` | `local` | `@config/index` | Target test environment (`local \| qa \| staging \| prod`, case-insensitive). Also used by `loadEnvData()` to resolve `<name>.<env>.json`. |
| `BASE_URL` | `http://localhost:3000` | `playwright.config.ts`, `@config/index` | Base URL for UI browser tests (`chromium`, `firefox`, `webkit`). Validated as `http:`/`https:` in `envConfig.ts`. |
| `API_BASE_URL` | `http://localhost:3000/api` *(in `.env.example`)*; falls back to `BASE_URL` | `playwright.config.ts`, `@config/index` | Base URL for HTTP API tests (`api` project). Falls back to `BASE_URL` (or `http://localhost:3000`) when unset/blank. Validated as `http:`/`https:` in `envConfig.ts`. |
| `WS_BASE_URL` | `ws://localhost:3000` *(in `.env.example`)*; auto-derived from `BASE_URL` if unset | `@config/index` | Base URL for WebSocket tests. When unset/blank, `envConfig.ts` derives it from `BASE_URL` (`http:` -> `ws:`, `https:` -> `wss:`). Validated as `ws:`/`wss:`. |
| `START_DEMO_APP` | `true` when `BASE_URL` is `localhost`/`127.0.0.1`, else `false` | `playwright.config.ts` | Auto-start `demo-app/server.mjs` via Playwright `webServer`. Set `false` when testing a real application. |
| `PW_WORKERS` / `WORKERS` | *(unset / CPU-based)* | `playwright.config.ts`, `@config/index` | Optional positive integer (`>= 1`) overriding the automatic worker count (half the logical CPU cores; `2` on CI). `PW_WORKERS` takes precedence over `WORKERS`. |
| `WEBKIT_WORKERS` | half of the global workers | `playwright.config.ts` | Concurrency cap for the `webkit` project only (WebKit is the heaviest engine). |
| `TEST_USERNAME` / `TEST_PASSWORD` | *(unset)* | `tests/data/testData.ts` | Override the sample login account from `tests/data/accounts.json` without committing secrets. |
| `HEADLESS` | `true` | `playwright.config.ts`, `@config/index` | Controls headless browser mode (`true`, `false`, `1`, or `0`, case-insensitive). |
| `LOG_LEVEL` | `info` | `@config/index`, `@core/logger` | Minimum structured logger verbosity (`debug \| info \| warn \| error \| silent`, case-insensitive). |

### Optional Execution & Timeout Variables (`src/config/envConfig.ts`)

`loadEnvConfig()` / `getConfig()` also validate these optional retry and timeout overrides. `playwright.config.ts` reads the same validated snapshot, so they apply to the Playwright runner and to the framework clients alike:

| Variable | Default | Validation Rule | Description |
| :--- | :--- | :--- | :--- |
| `PW_RETRIES` | `2` in CI, `0` locally | Non-negative integer (`>= 0`) | Configured retry count in `RuntimeConfig.execution.retries`. |
| `TEST_TIMEOUT_MS` | `30000` | Positive integer (`>= 1`) | Per-test timeout (`RuntimeConfig.timeouts.testMs`). |
| `EXPECT_TIMEOUT_MS` | `5000` | Positive integer (`>= 1`) | Assertion timeout (`RuntimeConfig.timeouts.expectMs`). |
| `ACTION_TIMEOUT_MS` | `10000` | Positive integer (`>= 1`) | UI action timeout (`RuntimeConfig.timeouts.actionMs`). |
| `NAVIGATION_TIMEOUT_MS` | `15000` | Positive integer (`>= 1`) | Navigation timeout (`RuntimeConfig.timeouts.navigationMs`). |
| `API_TIMEOUT_MS` | `15000` | Positive integer (`>= 1`) | HTTP API request timeout (`RuntimeConfig.timeouts.apiMs`). |
| `WS_TIMEOUT_MS` | `10000` | Positive integer (`>= 1`) | WebSocket connection/message timeout (`RuntimeConfig.timeouts.wsMs`). |

> **Validation:** `playwright.config.ts` calls `getConfig()` at startup, so any invalid value above (bad URL, non-numeric timeout, unknown `TEST_ENV`, and so on) stops the run immediately with a message naming the variable.

---

## Repository Structure

Where things live. As a test author you mostly touch `src/pages/`, `src/fixtures/pageFixtures.ts`, `tests/` and `tests/data/`. `reports/.gitkeep` is tracked so the folder exists, while generated reports stay gitignored.

```text
playwright-automation-framework/
├── demo-app/
│   └── server.mjs                          # Bundled demo app (UI + REST + WebSocket) for the sample suites
├── scripts/
│   └── reportRunner.mjs                    # Two-pass static Allure report runner (prepare, generate, run, clean, open)
├── src/
│   ├── core/
│   │   ├── errors/
│   │   │   ├── error.types.ts              # Categories, ScriptErrorCode, FeatureBugCode, serialization types
│   │   │   ├── frameworkError.ts           # Abstract base error with secret masking, freeze, toJSON, formatSummary
│   │   │   ├── scriptError.ts              # ScriptError class for script/data/config failures
│   │   │   ├── featureBugError.ts          # FeatureBugError class for application/contract defects
│   │   │   ├── errorClassifier.ts          # classifyError(), getErrorClassification(), type guards
│   │   │   ├── errorReporter.ts            # attachErrorClassification(), tagTestWithError(), emitAllureErrorMetadata() bridge
│   │   │   └── index.ts                    # Barrel exports (@core/errors)
│   │   ├── logger/
│   │   │   ├── logger.types.ts             # LOG_LEVELS, ILogger, LogEntry, LogScope, LoggerOptions
│   │   │   ├── structuredLogger.ts         # StructuredLogger, createLogger(), entry text formatters
│   │   │   ├── traceAttachmentHelper.ts    # attachLogsToTest(), capturePageDiagnostics(), attachFailureArtifacts()
│   │   │   └── index.ts                    # Barrel exports (@core/logger)
│   │   ├── reporting/
│   │   │   ├── reporting.types.ts          # AllureCategoryRule, AllureEnvironmentInfo, AllureErrorMetadataOptions
│   │   │   ├── allureConfig.ts             # ALLURE_RESULTS_DIR, getAllureCategories(), getAllureEnvironmentInfo()
│   │   │   ├── allureBridge.ts             # isLivePlaywrightTestInfo(), emitAllureErrorMetadata()
│   │   │   └── index.ts                    # Barrel exports (@core/reporting)
│   │   ├── ui/
│   │   │   ├── ui.types.ts                 # UIActionContext, WithUIContext, IUIActions, UI*Options
│   │   │   ├── uiActions.ts                # UIActions wrapper class & createUIActions() factory
│   │   │   └── index.ts                    # Barrel exports (@core/ui)
│   │   ├── api/
│   │   │   ├── api.types.ts                # HttpMethod, ExpectedStatus, ApiRetryConfig, ApiRequestOptions, ApiResponse, IApiClient
│   │   │   ├── apiValidators.ts            # Status & contract validation + isTransientApiError()
│   │   │   ├── apiClient.ts                # ApiClient class & createApiClient() factory
│   │   │   └── index.ts                    # Barrel exports (@core/api)
│   │   └── websockets/
│   │       ├── ws.types.ts                 # WebSocketConnectionState, WebSocketMessageFrame, WebSocketWaitOptions, IWebSocketClient
│   │       ├── wsClient.ts                 # ws-backed WebSocketClient class & createWebSocketClient() factory
│   │       └── index.ts                    # Barrel exports (@core/websockets)
│   ├── config/
│   │   ├── config.types.ts                 # TEST_ENVIRONMENTS, RuntimeConfig, ExecutionConfig, TimeoutConfig
│   │   ├── envPrimitives.ts                # Low-level env parsers (parseBoolean, parseUrl, parseEnum, etc.)
│   │   ├── envConfig.ts                    # loadEnvConfig(), getConfig(), resetConfigCache()
│   │   └── index.ts                        # Barrel exports (@config/index)
│   ├── utils/
│   │   ├── sanitization.ts                 # maskSensitiveData(), sanitizeRecord(), sanitizeUrl(), maskStringSecrets()
│   │   ├── helpers.ts                      # retryWithBackoff(), deepFreeze(), safeJsonStringify(), joinUrl(), etc.
│   │   ├── dataLoader.ts                   # loadJsonData(), loadEnvData(), parseJsonWithGuard(), resolveDataPath()
│   │   ├── auth.types.ts                   # AuthCredentials, AuthTokenPayload, AuthHeaders, IAuthProvider contracts
│   │   ├── staticAuthProvider.ts           # StaticTokenAuthProvider for static tokens/API keys
│   │   ├── apiAuthProvider.ts              # ApiAuthProvider, defaultTokenResponseExtractor, single-flight refresh
│   │   └── index.ts                        # Barrel exports (@utils/index)
│   ├── fixtures/
│   │   ├── cleanupRegistry.ts              # CleanupRegistry (LIFO teardown hooks & isolated error summary)
│   │   ├── fixture.types.ts                # FrameworkWorkerFixtures, FrameworkTestOptions, FrameworkTestFixtures, WebSocketFactory
│   │   ├── frameworkFixtures.ts            # Extended Playwright test & expect, lazy fixtures, failure observability
│   │   ├── pageFixtures.ts                 # Page Object fixtures (loginPage, dashboardPage); add yours here
│   │   ├── test.ts                         # Recommended test-suite entry point (@fixtures/test)
│   │   └── index.ts                        # Full fixtures & cleanup barrel exports (@fixtures/index)
│   └── pages/
│       ├── basePage.ts                     # Abstract BasePage (open, waitUntilLoaded, byTestId; no raw actions)
│       ├── loginPage.ts                    # Sample: sign-in page
│       ├── dashboardPage.ts                # Sample: dashboard (tasks, theme, sign-out)
│       └── index.ts                        # Barrel exports (@pages/index)
├── tests/
│   ├── data/
│   │   ├── accounts.json, users.json       # Sample test data (add <name>.<env>.json for per-env overrides)
│   │   ├── schemas.ts                      # Data/API types + runtime type guards
│   │   └── testData.ts                     # Typed loaders (getAccounts, getUsersData, uniqueEmail)
│   ├── ui/                                 # login.spec.ts, dashboard.spec.ts (chromium, firefox, webkit)
│   ├── api/                                # users.spec.ts (api project)
│   ├── websockets/                         # realtime.spec.ts (websockets project)
│   └── unit/                               # errors, dataLoader, uiActions, utils specs (unit project)
├── reports/
│   └── .gitkeep                            # Tracked placeholder; local reports/index.html & reports/history/ are gitignored
├── .env.example                            # Environment variable template (copy to .env)
├── .gitignore                              # Git ignore rules (ignores allure-results/, allure-report/, reports/* except .gitkeep)
├── package.json                            # npm scripts (test, report:*, typecheck) and devDependencies
├── playwright.config.ts                    # Playwright config, projects, envPrimitives, and Allure reporter integration
├── tsconfig.json                           # Strict TypeScript compiler options and path aliases
└── README.md                               # Framework documentation
```

### TypeScript Path Aliases (`tsconfig.json`)

The project is configured with wildcard path aliases in `tsconfig.json` so imports stay clean without `../../../` paths:

- `@core/*` -> `./src/core/*` — import core barrels directly: **`@core/errors`**, **`@core/logger`**, **`@core/reporting`**, **`@core/ui`**, **`@core/api`**, and **`@core/websockets`**.
- `@config/*` -> `./src/config/*` — because the alias maps `@config/*` (not bare `@config`), import the barrel via **`@config/index`** (or a specific file such as `@config/envPrimitives`).
- `@utils/*` -> `./src/utils/*` — similarly, import the barrel via **`@utils/index`** (or a specific file such as `@utils/sanitization`).
- `@fixtures/*` -> `./src/fixtures/*` — import `test` & `expect` for test specs via **`@fixtures/test`**, or import the full fixture/cleanup barrel via **`@fixtures/index`**.
- `@pages/*` -> `./src/pages/*` — import Page Objects via **`@pages/index`**.

---

## Framework Reference: Core Infrastructure

These are the foundational building blocks that the UI, API, WebSocket, fixture, and reporting layers build upon.

### 1. Error Taxonomy (`@core/errors`)

Failures are classified into two top-level categories so QA teams can separate test maintenance issues from real product defects:

- **`ScriptError` (`'SCRIPT_ERROR'` / `'Script Error'`)**: Test script, locator, test-data, or framework configuration issues (`LOCATOR_TIMEOUT`, `LOCATOR_NOT_FOUND`, `STRICT_MODE_VIOLATION`, `NAVIGATION_TIMEOUT`, `PAGE_CLOSED`, `INVALID_TEST_DATA`, `DATA_FILE_NOT_FOUND`, `DATA_VALIDATION_FAILED`, `CONFIG_INVALID`, `ENV_MISSING`, `FRAMEWORK_MISCONFIGURATION`, `ACTION_EXECUTION_FAILED`, `UNKNOWN_SCRIPT_ERROR`).
- **`FeatureBugError` (`'FEATURE_BUG'` / `'Feature Bug'`)**: Application defects, assertion failures, HTTP/contract mismatches, or protocol violations (`ASSERTION_FAILED`, `UNEXPECTED_HTTP_STATUS`, `CONTRACT_MISMATCH`, `BROKEN_APPLICATION_STATE`, `CONSOLE_OR_PAGE_ERROR`, `WEBSOCKET_PROTOCOL_ERROR`, `WEBSOCKET_UNEXPECTED_PAYLOAD`, `UNKNOWN_FEATURE_BUG`).

Both classes extend `FrameworkError`, which automatically masks secrets in error messages, `context`, `details`, `reproductionSteps`, and `cause` chains, freezes metadata snapshots, and provides `toJSON()` and `formatSummary()`.

**Key helpers:**
- `classifyError(error, options?)` & `getErrorClassification(error, options?)`: Normalizes unknown thrown values into `ScriptError` or `FeatureBugError`. Assertion failures (`expect(...)`, `AssertionError`, `ERR_ASSERTION`) are evaluated before timeout rules so assertion timeouts classify as `FeatureBugError` (`ASSERTION_FAILED`) rather than `ScriptError` (`LOCATOR_TIMEOUT`).
- `isFrameworkError()`, `isScriptError()`, `isFeatureBugError()`: Type guards for narrowing caught errors.
- `attachErrorClassification(error, testInfo, options?)`: Appends deduplicated `error_category` (`'Script Error'` or `'Feature Bug'`) and `error_code` annotations to `testInfo.annotations`, attaches a sanitized JSON artifact (default: `error-classification.json`) to Playwright test results, and bridges classification metadata to Allure via `emitAllureErrorMetadata()` when running inside a live Playwright test (without throwing if reporting fails).

### 2. Structured Logger & Failure Artifacts (`@core/logger`)

`StructuredLogger` (`ILogger`) emits structured, timestamped log entries with automatic sensitive-data masking across messages, metadata, and `testId`:

- **Factory & Scopes:** Use `createLogger(options?)` (defaults to `LOG_LEVEL` from `process.env`, scope `'FRAMEWORK'`, and a `1000`-entry in-memory ring buffer) and `logger.child(scope, testContext?)` to create scoped child loggers (`UI`, `API`, `WS`, `AUTH`, `CONFIG`, `TEST`, `DATA`, `FIXTURE`, `FRAMEWORK`, or custom strings). Child loggers share the parent's log level threshold, buffered entries, and optional custom `sink`.
- **Log Levels:** Supports `'debug' | 'info' | 'warn' | 'error' | 'silent'` (`LOG_LEVELS`), changeable at runtime via `setLevel()`.
- **Failure Attachment Helpers:**
  - `attachLogsToTest(testInfo, logger, options?)`: Attaches buffered entries as `execution-logs.json` (`application/json`) and plain-text `execution-logs.txt` (`text/plain`) without crashing teardown on error.
  - `capturePageDiagnostics(page, options?)`: Safely captures sanitized `pageUrl`, best-effort `pageTitle`, and a full-page screenshot buffer when a Playwright `Page` is open (`status`: `'attached' | 'skipped_no_page' | 'skipped_page_closed' | 'failed'`).
  - `attachFailureArtifacts(testInfo, options?)`: Orchestrates screenshot attachment (`failure-screenshot.png`), existing Playwright `'trace'` attachment detection (without calling `context.tracing.stop()`), `attachErrorClassification()`, and `attachLogsToTest()` safely during test teardown.

### 3. Runtime Configuration (`@config/index`)

- `loadEnvConfig(options?)`: Loads `.env` (unless disabled via `envFilePath: false` or bypassed with a custom `options.env` map), validates all environment variables, and returns a deeply frozen `RuntimeConfig` snapshot (`testEnv`, `baseUrl`, `apiBaseUrl`, `wsBaseUrl`, `logLevel`, `execution`, `timeouts`). Caches the `process.env` snapshot unless `forceReload: true` is passed.
- `getConfig()`: Returns the cached `RuntimeConfig` snapshot, loading it on first access.
- `resetConfigCache()`: Clears the cached snapshot (useful in unit tests that mutate `process.env`).
- Low-level primitives (`envPrimitives.ts`): Exports `isCIEnvironment`, `parseBoolean`, `parsePositiveInt`, `parseNonNegativeInt`, `parseUrl`, `parseEnum`, `requireEnv`, and `resolveWorkerCount`.

### 4. Type-Safe Data Loaders, Sanitization & Auth Contracts (`@utils/index`)

- **JSON & Environment Data Loaders (`dataLoader.ts`):**
  - `loadJsonData<T>(filePath, validatorOrOptions?)`: Synchronously reads and parses a JSON file (resolved relative to `process.cwd()` or `baseDir`), optionally validating the payload with a TypeScript `TypeGuard<T>` or structured `DataValidator<T>`. Throws `ScriptError` (`DATA_FILE_NOT_FOUND`, `INVALID_TEST_DATA`, or `DATA_VALIDATION_FAILED`).
  - `loadEnvData<T>(baseName, options?)`: Loads `tests/data/<baseName>.<env>.json` (using `options.env` or `getConfig().testEnv`), falling back to `tests/data/<baseName>.json` only when the environment-specific file does not exist. If the environment-specific file exists and is malformed or fails validation, the error is thrown immediately.
  - `parseJsonWithGuard<T>(rawJson, validator?, sourceLabel?)` & `resolveDataPath(filePath, baseDir?)`: Parse and validate in-memory JSON payloads or resolve test-data file paths with `ScriptError` diagnostics.
- **Sensitive Data Sanitization (`sanitization.ts`):**
  - `maskSensitiveData()`, `sanitizeRecord()`, `sanitizeUrl()`, `maskStringSecrets()`, and `isSensitiveKey()` automatically redact sensitive keys (`password`, `token`, `authorization`, `apiKey`, `secret`, `cookie`, `sessionId`, `bearer`, `credential`, etc.), `Bearer`/`Basic` headers, URL userinfo passwords, and sensitive query parameters with `'[REDACTED]'`, while safely handling circular references (`'[Circular]'`), deep nesting (`'[MaxDepth]'`), and unreadable getters (`'[Unreadable]'`).
- **General Utilities (`helpers.ts`):**
  - `retryWithBackoff(operation, options?)`: Exponential backoff retry helper with `shouldRetry`, `onRetry`, and `AbortSignal` support. **Strictly intended for non-UI infrastructure, HTTP API, and WebSocket operations** — never use it for UI actions or assertions, which must rely on Playwright's native auto-waiting and web-first assertions.
  - `deepFreeze()`, `isPlainObject()`, `formatDuration()`, `safeJsonStringify()`, `resolveProjectPath()`, and `joinUrl()`.
- **Authentication Boundary Types (`auth.types.ts`):**
  - Exports TypeScript contracts (`AuthCredentials`, `AuthTokenPayload`, `AuthHeaders`, `IAuthProvider`) implemented by `StaticTokenAuthProvider` and `ApiAuthProvider` (all re-exported via `@utils/index`).

---

## Framework Reference: Clients, UI Wrappers & Fixtures

The reusable protocol clients, UI interaction wrapper, authentication providers, and Playwright test fixtures, built on top of the core infrastructure.

### 1. UI Actions Wrapper (`@core/ui`)

`UIActions` (`IUIActions`) and `createUIActions(options)` wrap Playwright `Page` and `Locator` interactions with observability without altering Playwright's built-in auto-waiting, strictness, or actionability semantics:

- **Framework Rule:** Tests and Page Objects should use the `ui` fixture (`UIActions`) rather than calling raw `page.click()`, `page.fill()`, etc. directly.
- **Native `Locator` & Option Preservation:** All element methods accept Playwright `Locator` instances and merge native Playwright options (e.g., `timeout`, `force`, `position`, `strict`, `waitUntil`, `state`) cleanly with `UIActionContext` (`WithUIContext<T>`).
  - **Navigation & Page queries:** `goto()`, `waitForLoadState()`, `reload()`, `getPageTitle()`, `getCurrentUrl()`.
  - **Element actions & reads:** `click()`, `dblclick()`, `fill()`, `clear()`, `type()` / `pressSequentially()`, `press()`, `selectOption()` / `select()`, `check()`, `uncheck()`, `hover()`, `focus()`, `scrollIntoView()`, `getText()` (supports `useInnerText` and `trim`), `getInputValue()`, `getAttribute()`, `isVisible()`, `isEnabled()`, `isChecked()`.
  - **State waits:** `waitFor()`, `waitForVisible()`, `waitForHidden()`, `waitForAttached()`, `waitForDetached()`.
  - **Advanced interactions:**
    - `rightClick(locator)`.
    - `dragTo(source, target)`.
    - `uploadFiles(input, files)`: accepts paths or `{ name, mimeType, buffer }` payloads, and `[]` clears the selection. Only file names and the count are logged.
    - `download(trigger, { saveAs? })`: returns the Playwright `Download`.
    - `handleDialog(trigger, { action: 'accept' | 'dismiss', promptText? })`: returns `{ type, message }`. If no dialog appears it throws a `ScriptError` with code `ACTION_EXECUTION_FAILED`.
    - `clickAndWaitForPopup(trigger)`: returns the new `Page`.
    - `forPage(page)`: a wrapper for that page that shares the same logger and test info.
    - `frame(selector)`: returns a `FrameLocator`, and locators built from it work with every method.
  - **Assertions:** `expectVisible()`, `expectHidden()`, `expectText()`, `expectContainsText()`, `expectValue()`, `expectCount()`, `expectEnabled()`, `expectDisabled()`, `expectChecked({ checked? })`, `expectAttribute()`, `expectUrl()`, `expectTitle()`.
    - They use Playwright's auto-retrying `expect` and are logged, step-wrapped and evidenced like actions.
    - A failure throws a `FeatureBugError` with code `ASSERTION_FAILED`. `expectValue()` logs only the expected value's length.
- **`UIActionContext` Metadata:**
  - `description?: string`: Human-readable target label included in logs, step history, and error context (falls back to `locator.description()`, then `locator.toString()`).
  - `stepName?: string`: Custom step label override for structured logs, `test.step(...)`, and step history.
  - `suppressFailureArtifacts?: boolean`: Suppresses automatic `attachFailureArtifacts()` calls on expected-negative checks.
- **Automatic Step History & Secret Safety:** Retains up to `maxStepHistory` (default `50`) sanitized step labels via `getStepHistory()`, wraps actions in Playwright `test.step(...)` when inside a test runner, and logs `{ valueLength }` instead of raw input strings for `fill()`, `type()`, and `pressSequentially()`.
- **Classification & Failure Artifacts:** Failed actions run through `classifyError()` with `reproductionSteps` attached (normalizing navigation `LOCATOR_TIMEOUT` into `ScriptErrorCode.NAVIGATION_TIMEOUT`) and trigger `attachFailureArtifacts()` automatically when `testInfo` is bound and `suppressFailureArtifacts !== true`.

### 2. API Client & Validators (`@core/api`)

`ApiClient` (`IApiClient`) and `createApiClient(options)` wrap Playwright's `APIRequestContext` for typed, observable HTTP testing:

- **HTTP Methods:** `get()`, `post()`, `put()`, `patch()`, `delete()`, and generic `request(method, endpoint, options?)` (`GET | POST | PUT | PATCH | DELETE | HEAD | OPTIONS`), returning an `ApiResponse<T>` (`status`, `statusText`, `ok`, `headers`, `data`, `rawText`, `durationMs`, sanitized `url`).
- **Status Assertions (`expectedStatus`):** Accepts a status code number, array of allowed status codes, or predicate `(status: number) => boolean` (defaults to `200..299`). Unexpected statuses throw `FeatureBugError` (`FeatureBugCode.UNEXPECTED_HTTP_STATUS`) with sanitized request/response context and a truncated response preview.
- **Contract Validation (`validator`):** Accepts any `DataSchemaValidator<T>` (`TypeGuard<T>` or `DataValidator<T>`). Invalid JSON bodies or failed schema validations throw `FeatureBugError` (`FeatureBugCode.CONTRACT_MISMATCH`), whereas malformed validator return values throw `ScriptError` (`ScriptErrorCode.DATA_VALIDATION_FAILED`).
- **Opt-In Transient Retries (`retry`):** Disabled by default. When `retry.enabled: true` (via client `defaultRetry` or per-request `retry`), delegates to `retryWithBackoff()` using `isTransientApiError()` (retrying `DEFAULT_TRANSIENT_HTTP_STATUSES` `[408, 429, 500, 502, 503, 504]` or custom `retryOnStatuses`, plus network/timeout errors). Retries only idempotent methods (`GET`, `HEAD`, `PUT`, `DELETE`, `OPTIONS`) unless `retryNonIdempotent: true` is set, and never retries `CONTRACT_MISMATCH` or `AbortError`.
- **401 Refresh-and-Retry:** When `authProvider` is attached and `refreshAuthOnUnauthorized !== false` (default `true`), receiving HTTP `401` (when `401` is not expected and `skipAuth !== true`) calls `authProvider.invalidateToken?.()`, refreshes headers via `getAuthHeaders(true)`, and retries the request once.
- **Resource Lifecycle & Diagnostics:** `dispose()` is idempotent and disposes the underlying `requestContext` only when `ownsRequestContext` is `true` (default `false` when sharing Playwright's `{ request }` fixture). On failure, automatically calls `attachErrorClassification()` when `testInfo` is present.

### 3. WebSocket Client (`@core/websockets`)

`WebSocketClient` (`IWebSocketClient`) and `createWebSocketClient(options)` provide an observable WebSocket client backed by the `ws` library:

- **Lifecycle & Connection (`connect`, `close`, `isConnected`, `getState`):**
  - Connects to a relative path (resolved against `baseUrl` / `config.wsBaseUrl`) or an absolute `ws://` / `wss://` URL.
  - Supports subprotocols (`protocols`), handshake `headers` (case-insensitively merged over `defaultHeaders` and `authProvider.getAuthHeaders()`), `timeoutMs`, `skipAuth`, and `wsOptions`.
  - Tracks connection state (`'idle' | 'connecting' | 'open' | 'closing' | 'closed'`).
  - `close(code?, reason?)` is idempotent (defaults to code `1000`, `'Normal closure'`), rejects pending waiters cleanly, waits up to `Math.min(timeoutMs, 2000)` ms for the close handshake, and terminates the transport if the handshake times out.
- **Messaging (`send`, `sendJson`, `ping`):** Sends raw `string | Buffer` payloads, JSON-serialized payloads (`sendJson`), and WebSocket `ping` frames with payload validation and diagnostic logging.
- **Race-Free `waitForMessage` & Buffering:**
  - Registers the transport `message` listener before the upgrade completes so early server frames emitted on connect are never missed.
  - Decodes inbound frames into frozen `WebSocketMessageFrame<T>` records (`data`, `rawText`, `isBinary`, `receivedAt`, monotonic `sequence`) and retains up to `maxBufferedMessages` (default `1000`) frames.
  - `waitForMessage<T>(predicateOrOptions?)` checks the unconsumed FIFO queue first, then awaits incoming frames until `timeoutMs`, applying optional `predicate`, `parseJson`, and schema `validator` (`DataSchemaValidator<T>`).
  - Handshake/socket/timeout failures throw `FeatureBugError` (`WEBSOCKET_PROTOCOL_ERROR`); invalid JSON or schema failures throw `FeatureBugError` (`WEBSOCKET_UNEXPECTED_PAYLOAD`).
- **History Inspection:** `getReceivedMessages()` returns a defensive read-only copy of all buffered frames; `clearMessages()` clears both `receivedMessages` and the unconsumed wait queue.

### 4. Authentication Providers (`@utils/index`)

- **`StaticTokenAuthProvider`**: Implements `IAuthProvider` for pre-provisioned API keys or bearer tokens (`token`, optional `headerName` defaulting to `'Authorization'`, optional `tokenType` defaulting to `'Bearer'` for `'Authorization'` or `''` otherwise, and `extraHeaders`). Trims surrounding token whitespace, masks raw tokens from `toJSON()`, and exposes `getToken()`, `getAuthHeaders()`, and no-op `invalidateToken()`.
- **`ApiAuthProvider`**: Implements `IAuthProvider` for dynamic HTTP token acquisition (using Playwright `APIRequestContext` + `tokenEndpoint` + `credentials`/`requestBody`) or a custom `fetchToken` callback:
  - **`defaultTokenResponseExtractor`**: Extracts `access_token | token | accessToken | jwt`, `token_type | tokenType`, `expires_in | expiresIn`, `expires_at | expiresAt`, and `refresh_token | refreshToken` (including unwrapping single-level `{ data: { ... } }` envelopes), or override with `extractTokenPayload`.
  - **Caching & Single-Flight Refresh Coalescing**: Reuses cached tokens outside `refreshBufferMs` (default `30_000` ms) and coalesces concurrent `getToken()` / `getAuthHeaders()` calls into a single in-flight request.
  - **Generation-Safe `invalidateToken()`**: Clears cached/in-flight state and increments an internal generation counter so stale in-flight responses cannot repopulate the cache.

### 5. Playwright Fixtures & Teardown (`@fixtures/test` / `@fixtures/index`)

Import `test` and `expect` from **`@fixtures/test`** in test suites (or import `CleanupRegistry` and fixture types from **`@fixtures/index`**):

- **Worker-Scoped Fixture (`FrameworkWorkerFixtures`):**
  - `runtimeConfig`: Validated, frozen `RuntimeConfig` snapshot from `getConfig()`.
- **Test-Scoped Fixtures (`FrameworkTestFixtures`):**
  - `logger`: `StructuredLogger` scoped to `'TEST'` with `testInfo.testId` and `testInfo.workerIndex`.
  - `cleanup`: `CleanupRegistry` (`ICleanupRegistry`) executing `registerCleanup(task, label?)` hooks in strict **LIFO order** during teardown (`runAll()`). Each hook failure is isolated so remaining cleanup tasks always run, and any failed cleanup records are attached as `cleanup-errors.json`.
  - `authProvider`: Resolves to `authProviderOption` if configured; otherwise automatically instantiates `ApiAuthProvider` (with its own isolated `APIRequestContext` disposed in teardown) when both `authCredentials` and `authTokenEndpoint` are provided; otherwise `undefined`.
  - `ui`: `UIActions` bound to `page`, `logger`, `testInfo`, and `runtimeConfig`.
  - `api`: `ApiClient` bound to Playwright's `{ request }`, `logger`, `runtimeConfig`, optional `apiBaseUrlOverride`, optional `authProvider`, and `testInfo`.
  - `ws` & `createWs`: Primary `WebSocketClient` (`ws`) and `WebSocketFactory` (`createWs(overrides?)`) bound to `logger`, `runtimeConfig`, optional `wsBaseUrlOverride`, optional `authProvider`, and `testInfo`. All clients created during the test are closed automatically in reverse creation order during teardown.
- **Configurable `test.use(...)` Options (`FrameworkTestOptions`):**
  - `authProviderOption`: Inject a pre-configured `IAuthProvider` (e.g., `new StaticTokenAuthProvider(...)`).
  - `authCredentials`: `AuthCredentials` used to auto-create `ApiAuthProvider`.
  - `authTokenEndpoint`: Relative path or URL paired with `authCredentials`.
  - `apiBaseUrlOverride`: Per-file or `test.describe` override for `api` base URL.
  - `wsBaseUrlOverride`: Per-file or `test.describe` override for `ws` / `createWs` base URL.
- **Lazy Browser Isolation:** Because Playwright resolves fixtures lazily from each test's destructured parameters, tests in `api`, `websockets`, or `unit` projects that do not request `ui` or `page` never launch a browser process.
- **Automatic Deduplicated Failure Capture:** An internal auto-fixture (`_failureObservability`) and wrapped `page` teardown inspect `getAttachmentState(testInfo)` (`hasClassification`, `hasScreenshot`, `hasLogs`) and `hasTestFailed(testInfo)`, normalizing plain Playwright `TestInfoError` objects via `normalizeTestError()` and attaching only missing artifacts (`error-classification.json`, `execution-logs.json`, `execution-logs.txt`, `failure-screenshot.png`) without duplicating artifacts already captured by `UIActions`, `ApiClient`, or `WebSocketClient`.

**Fixture usage at a glance** (full step-by-step versions in [Writing Tests](#writing-tests-step-by-step-templates)):

```ts
import { test, expect } from '@fixtures/test';
import { StaticTokenAuthProvider } from '@utils/index';

// Optional per-file / per-describe overrides:
test.use({
  authProviderOption: new StaticTokenAuthProvider({ token: 'demo-token' }),
});

// UI test (launches browser lazily because { ui } is requested):
test('example UI flow', async ({ ui }) => {
  await ui.goto('/login', { description: 'Login page' });
  await ui.fill(ui.page.getByLabel('Email'), 'qa@example.com', { description: 'Email input' });
  await ui.click(ui.page.getByRole('button', { name: 'Sign in' }), { stepName: 'Submit login' });
  await expect(ui.page).toHaveURL(/dashboard/);
});

// API + LIFO cleanup test (no browser launched):
test('example API flow', async ({ api, cleanup }) => {
  const created = await api.post<{ id: string }>('/items', {
    data: { name: 'widget' },
    expectedStatus: 201,
  });

  cleanup.registerCleanup(async () => {
    await api.delete(`/items/${created.data.id}`, { expectedStatus: [200, 204] });
  }, 'Delete created item');

  expect(created.data.id).toBeTruthy();
});

// WebSocket test (no browser launched; auto-closed on teardown):
test('example WebSocket flow', async ({ ws }) => {
  await ws.connect('/events');
  await ws.sendJson({ type: 'ping' });
  const frame = await ws.waitForMessage((data) => typeof data === 'object' && data !== null);
  expect(frame.sequence).toBeGreaterThan(0);
});
```

---

## Static Historical Reporting

The framework integrates **Allure** (`allure-playwright`, `allure-js-commons`, `allure-commandline`) with a two-pass static report generator (`scripts/reportRunner.mjs`) so QA engineers get rich failure categorization, trend graphs, and attachment inspection without running `allure serve` or a CI server.

### 1. How the Two-Pass Static Report Pipeline Works

When you run tests via `npm test` (or any `npm run test:*` script), `scripts/reportRunner.mjs` orchestrates three stages automatically:

1. **Prepare (`prepare`):** Deletes any stale `allure-results/` directory, creates a fresh `allure-results/`, ensures `reports/.gitkeep` exists, and copies prior run history from `reports/history/` into `allure-results/history/` so trend charts continue across runs.
2. **Execute Playwright (`run`):** Runs `playwright test` (forwarding any extra `--` flags) with the `'allure-playwright'` reporter configured in `playwright.config.ts`, writing raw `*-result.json`, `categories.json`, `environment.properties`, and test attachments into `allure-results/`.
3. **Two-Pass Generate (`generate`):** Always runs in a `finally` block—even when tests fail—while preserving Playwright's original exit code (skipping cleanly if `allure-results/` has no `*-result.json` files):
   - **Pass A (History Update):** Runs `allure generate allure-results --clean -o allure-report` and copies the updated `allure-report/history/` back into `reports/history/` for future runs.
   - **Pass B (Static Single-File HTML):** Runs `allure generate allure-results --single-file --clean -o <temp-staging-dir>` and copies the resulting self-contained `index.html` to `reports/index.html`, then removes the temporary staging directory.

Because `reports/index.html` is a self-contained single file, you can open it directly in any browser (`file:///.../reports/index.html`) or run `npm run report:open`—no local HTTP server, `allure serve`, or CI platform is required.

> **Git Hygiene:** `.gitignore` ignores `allure-results/`, `allure-report/`, and `reports/*` while keeping `!reports/.gitkeep` tracked, so generated local reports and history never pollute version control.

### 2. Failure Categorization (`Script Error` vs. `Feature Bug`)

Allure automatically groups failures into **`Script Error`** and **`Feature Bug`** in the **Categories** tab using two complementary mechanisms:

- **Ordered Category Rules (`getAllureCategories()` in `src/core/reporting/allureConfig.ts`):**
  1. Stack-trace match on `\bFeatureBugError\b` (`Status.FAILED`, `Status.BROKEN`) -> **`Feature Bug`**
  2. Stack-trace match on `\bScriptError\b` (`Status.FAILED`, `Status.BROKEN`) -> **`Script Error`**
  3. Assertion message patterns (`expect(...).`, `Timed out ... waiting for expect(`, `AssertionError`, `ERR_ASSERTION`) -> **`Feature Bug`**
  4. Playwright infrastructure/timeout patterns (`TimeoutError`, `Timeout ...ms exceeded`, `Test timeout of ...ms exceeded`, `strict mode violation`, closed page/context/browser/session, `waiting for locator(`, `waiting for navigation`, detached element, pointer interception) -> **`Script Error`**
  5. Status-based fallbacks: remaining `Status.FAILED` -> **`Feature Bug`**; remaining `Status.BROKEN` -> **`Script Error`**
- **Allure Metadata Bridge (`emitAllureErrorMetadata()` in `src/core/reporting/allureBridge.ts` & `src/core/errors/errorReporter.ts`):**
  - `attachErrorClassification()` records Playwright `testInfo.annotations` (`error_category`, `error_code`), attaches `error-classification.json`, and calls `emitAllureErrorMetadata(testInfo, classification)`.
  - `emitAllureErrorMetadata()` verifies `isLivePlaywrightTestInfo(testInfo)` (safely no-oping for unit-test mocks or calls outside a live test runner), deduplicates per live `testInfo` via a `WeakSet`, emits Allure `error_category` and `error_code` labels plus the category tag, and suppresses any Allure emission error so reporting never masks the original test failure.

### 3. Environment Metadata, Steps & Failure Artifacts in Allure

- **Environment Widget (`getAllureEnvironmentInfo()`):** Populates Allure's **Environment** panel with sanitized metadata (`test_env`, sanitized `base_url` and `api_base_url` with credentials/query params redacted, `node_version`, `os_platform`, `os_release`, and resolved `workers`).
- **Reproduction Steps (`test.step`):** `UIActions` wraps actions in Playwright `test.step(...)` when inside a live test runner, and `allure-playwright` is configured with `detail: true` and `suiteTitle: true`, rendering step-by-step execution traces directly in each test case.
- **Failure Artifacts:** Failed tests automatically attach `failure-screenshot.png` (when a page is open), `execution-logs.json`, `execution-logs.txt`, `error-classification.json`, Playwright `trace` (for UI/`api` projects), and `cleanup-errors.json` (if any LIFO cleanup hook fails), all inspectable inside `reports/index.html`.

---

## Available Commands

These are the exact npm scripts defined in `package.json`:

| Command | Underlying Script | Purpose |
| :--- | :--- | :--- |
| `npm test` | `node scripts/reportRunner.mjs run` | Prepares Allure history, runs all Playwright projects (`chromium`, `firefox`, `webkit`, `api`, `websockets`, `unit`), and generates `reports/index.html` & `reports/history/`. |
| `npm run test:ui` | `node scripts/reportRunner.mjs run --project=chromium --project=firefox --project=webkit` | Prepares history, runs `tests/ui/` across Chromium, Firefox, and WebKit, and updates the static Allure report. |
| `npm run test:api` | `node scripts/reportRunner.mjs run --project=api` | Prepares history, runs API tests under `tests/api/`, and updates the static Allure report. |
| `npm run test:ws` | `node scripts/reportRunner.mjs run --project=websockets` | Prepares history, runs WebSocket tests under `tests/websockets/`, and updates the static Allure report. |
| `npm run test:unit` | `node scripts/reportRunner.mjs run --project=unit` | Prepares history, runs framework unit tests under `tests/unit/`, and updates the static Allure report. |
| `npm run test:chromium` | `node scripts/reportRunner.mjs run --project=chromium` | Prepares history, runs `tests/ui/` in Desktop Chrome (`chromium`), and updates the static Allure report. |
| `npm run test:firefox` | `node scripts/reportRunner.mjs run --project=firefox` | Prepares history, runs `tests/ui/` in Desktop Firefox (`firefox`), and updates the static Allure report. |
| `npm run test:webkit` | `node scripts/reportRunner.mjs run --project=webkit` | Prepares history, runs `tests/ui/` in Desktop Safari (`webkit`), and updates the static Allure report. |
| `npm run test:raw` | `playwright test` | Runs Playwright directly without the `reportRunner.mjs` prepare/generate wrapper (raw `allure-results/` and `playwright-report/` are still emitted). |
| `npm run report:prepare` | `node scripts/reportRunner.mjs prepare` | Resets `allure-results/` and restores prior `reports/history/` into `allure-results/history/`. |
| `npm run report:generate` | `node scripts/reportRunner.mjs generate` | Generates updated `reports/history/` and self-contained `reports/index.html` from existing `allure-results/`. |
| `npm run report:open` | `node scripts/reportRunner.mjs open` | Prints the `file://` URL of `reports/index.html` and opens it in your default browser. |
| `npm run report:clean` | `node scripts/reportRunner.mjs clean` | Removes `allure-results/`, `allure-report/`, and generated `reports/` files while preserving `reports/.gitkeep`. Pass `-- --keep-history` to retain `reports/history/`. |
| `npm run typecheck` | `tsc --noEmit` | Runs strict TypeScript type-checking across `src/`, `tests/`, and `playwright.config.ts`. |

> **Forwarding Playwright Flags & Preserving Exit Codes:**  
> All `npm test` and `npm run test:*` commands forward extra CLI arguments after `--` directly to `playwright test` (for example, `npm test -- --grep @smoke` or `npm run test:chromium -- --headed`). Even when one or more tests fail, `reportRunner.mjs` still generates `reports/index.html` and `reports/history/` and exits with Playwright's original non-zero exit code.

---

## Execution, Workers & Failure Artifacts

`playwright.config.ts` configures the following execution behavior out of the box:

### Parallelism & Worker Configuration

- **Parallel by Default:** `fullyParallel: true` is enabled across the suite.
- **Dynamic CPU Scaling:** When `PW_WORKERS` (or `WORKERS`) is not set, `workers` is half the host's logical CPU cores (`os.availableParallelism() / 2`, minimum `1`), which is roughly the physical core count. Each worker drives a full browser, so one worker per logical (hyper-threaded) core oversubscribes the machine. Benchmarked on a 12-thread laptop, 6 workers finished the UI matrix faster than 12, and 12 caused browser start-up timeouts.
- **Environment Override:** Set `PW_WORKERS=<number>` (or `WORKERS=<number>`) in `.env` or your environment to force an explicit worker count (must be `>= 1`).
- **WebKit Cap:** The `webkit` project uses at most half the global workers (`WEBKIT_WORKERS` to override), because WebKit page creation is the first thing to stall under heavy load.
- **CI Mode Behavior:** When `CI` is set to a truthy value (any non-empty value other than `'false'` or `'0'`), `playwright.config.ts`:
  - Caps auto-detected workers at **`2`** (`Math.min(cpuCores, 2)`) unless `PW_WORKERS`/`WORKERS` is explicitly set.
  - Sets `forbidOnly: true` to fail accidental `.only` tests in CI.
  - Sets `retries: 2` (compared to `0` retries locally; override with `PW_RETRIES`).

### Timeouts (`playwright.config.ts`)

- **Test timeout:** `30,000 ms` (`TEST_TIMEOUT_MS`)
- **Assertion (`expect`) timeout:** `5,000 ms` (`EXPECT_TIMEOUT_MS`)
- **Action timeout:** `10,000 ms` (`ACTION_TIMEOUT_MS`)
- **Navigation timeout:** `15,000 ms` (`NAVIGATION_TIMEOUT_MS`)

All four come from the validated `RuntimeConfig`, so the variables in brackets change them for the runner. `API_TIMEOUT_MS` and `WS_TIMEOUT_MS` apply to the API and WebSocket clients.

### Reporters & Failure Artifacts

- **Configured Playwright Reporters:**
  - Console `list` reporter
  - Built-in Playwright `html` reporter (`playwright-report/`, with `open: 'never'`; viewable via `npx playwright show-report`)
  - `allure-playwright` reporter (`allure-results/`, configured with `detail: true`, `suiteTitle: true`, `getAllureEnvironmentInfo()`, and `getAllureCategories()`; compiled to static `reports/index.html` via `scripts/reportRunner.mjs` and viewable via `npm run report:open`)
- **UI Projects (`chromium`, `firefox`, `webkit`):**
  - `trace: 'retain-on-failure'`
  - `screenshot: 'only-on-failure'`
  - `video: 'retain-on-failure'`
- **`api` Project:**
  - `trace: 'retain-on-failure'`, `screenshot: 'off'`, `video: 'off'`
- **`websockets` & `unit` Projects:**
  - `trace: 'off'`, `screenshot: 'off'`, `video: 'off'`
- **Automatic Failure Attachment Pipeline (`@fixtures/test`):** When tests run through `@fixtures/test`, `UIActions`, `ApiClient`, `WebSocketClient`, and fixture teardown hooks automatically coordinate via `getAttachmentState()` to enrich failed tests with `error_category` / `error_code` annotations and Allure labels/tags, `error-classification.json`, `execution-logs.json`, `execution-logs.txt`, `failure-screenshot.png` (when a page is open), and `cleanup-errors.json` (if any cleanup hook fails) while preserving Playwright's native `trace` attachments without duplicate attachments.

---

## Implementation Roadmap (Phases 1–6)

| Phase | Scope | Status |
| :--- | :--- | :--- |
| **Phase 1: Project Scaffolding & Core Config** | Directory structure, `package.json`, strict `tsconfig.json`, `.gitignore` (with `# tests/unit/` commented out), `.env.example`, `playwright.config.ts`, and baseline `README.md`. | **Complete** |
| **Phase 2: Core Infrastructure (Logging, Errors & Data)** | Error taxonomy (`ScriptError` vs. `FeatureBugError`, classifier & reporter), structured logger & failure artifact attachments, validated runtime config loader, sanitization, retry/helpers, JSON/env data loaders, and `IAuthProvider` boundary types (`src/core/errors/`, `src/core/logger/`, `src/config/`, `src/utils/`). | **Complete** |
| **Phase 3: Reusable UI Wrappers, API & WebSocket Clients** | `UIActions` wrapper (`src/core/ui/`), `ApiClient` & validators (`src/core/api/`), `ws`-backed `WebSocketClient` (`src/core/websockets/`), `StaticTokenAuthProvider` & `ApiAuthProvider` (`src/utils/`), and shared Playwright fixtures, `CleanupRegistry` LIFO teardown, & deduplicated failure capture (`src/fixtures/`). | **Complete** |
| **Phase 4: Reporting Pipeline** | Allure reporter integration (`src/core/reporting/`), `Script Error` vs. `Feature Bug` categorization & `errorReporter.ts` metadata bridge, and automated two-pass static single-file HTML report generation with trend history retention in `reports/` (`scripts/reportRunner.mjs`). | **Complete** |
| **Phase 5: Sample Suites & Framework Unit Tests** | Bundled demo app (`demo-app/`), `BasePage` + sample Page Objects and page fixtures (`src/pages/`, `src/fixtures/pageFixtures.ts`), typed test data (`tests/data/`), sample UI/API/WebSocket suites (`tests/{ui,api,websockets}/`), and framework unit tests (`tests/unit/`). | **Complete** |
| **Phase 6: Documentation & Final Audit** | Step-by-step UI/API/WebSocket/data templates, run guide and troubleshooting in `README.md`. Audit fixes: runner timeouts/retries now honour env vars, worker default tuned, WebKit concurrency cap. | **Complete** |

---

## Troubleshooting

| Symptom | Likely cause and fix |
| :--- | :--- |
| `Test timeout of 30000ms exceeded while running "beforeEach" hook`, trace shows **Create page** taking ~30 s | The machine is overloaded (too many browsers at once, often WebKit/Firefox). Lower `PW_WORKERS` (try `4`) and/or `WEBKIT_WORKERS` in `.env`. |
| The `[WebServer]` fails to start (`EADDRINUSE`) or UI tests hit the wrong app | Another process owns port 3000. Locally, Playwright reuses whatever already answers `/api/health` on that port. Stop the other process, or move `BASE_URL` to a free port (the demo app follows it). |
| `browserType.launch: Executable doesn't exist` | Run `npx playwright install chromium firefox webkit`. |
| Report not generated / `allure` errors | Install Java 8+ and make sure `java -version` works in the same terminal. |
| `Invalid URL ... for environment variable BASE_URL` | Fix the value in `.env`. Every variable is validated at startup. |
| Failure categorized as **Script Error** but you believe it is a product bug | Assert the behaviour explicitly with `expect(...)`. Assertion failures are categorized as **Feature Bug**, while locator timeouts are **Script Error**. |
