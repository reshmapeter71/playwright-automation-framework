# Master Architecture Prompt: Playwright TypeScript Automation Framework

## 1. Objective
Architect, build, and document a scalable, maintainable, and QA-friendly **Playwright TypeScript Automation Framework** supporting **UI, API, and WebSocket** testing. 

The framework must abstract away technical complexity so end-user QA engineers can write readable, reliable tests effortlessly, while enforcing strict engineering best practices (SOLID principles, DRY, Type Safety, and Design Patterns such as Page Object Model and Factory).

---

## 2. Multi-Agent Orchestration & Micro-Development Workflow
This project must be built using a **phase-by-phase micro-development** approach with strict multi-agent role separation:

### Agent Roles
1. **Planner Agent:** Breaks down each phase into granular, atomic tasks and maintains the architectural roadmap.
2. **Designer Agent:** Defines the directory structure, interfaces, error taxonomy, and component contracts before any code is written.
3. **Implementer Agents:** Execute implementation tasks. **Strict Constraint:** Each Implementer Agent must execute **only one atomic task at a time**.
4. **Reviewer Agent:** Audits all generated code for SOLID compliance, TypeScript strictness, clean error handling, and adherence to Playwright best practices.
5. **Documentation Agent:** Maintains a clear, generic, QA-friendly `README.md` and inline JSDoc comments in sync with every code change.
6. **Maintainer Agent:** Orchestrates all agents, verifies that every deliverable matches this Master Prompt, and gates progression to the next phase.

### Phase Gate Protocol (Mandatory)
At the end of **every phase**, the Maintainer Agent must pause and output:
- **Completed:** A clear summary of what was implemented and verified in the current phase.
- **Next Steps:** The exact scope of the upcoming phase.
- Wait for user confirmation before proceeding to the next phase.

---

## 3. Core Architectural Requirements

### A. Directory Structure
Scaffold a clean, modular repository:
```text
playwright-automation-framework/
├── src/
│   ├── core/
│   │   ├── ui/               # Custom Playwright Action Wrappers (click, fill, etc.)
│   │   ├── api/              # Dedicated API Request Client & contract validators
│   │   ├── websockets/       # Dedicated WebSocket Handler
│   │   ├── errors/           # Custom Error Taxonomy (ScriptError vs. FeatureBugError)
│   │   └── logger/           # Structured Logger & Trace attachment utilities
│   ├── fixtures/             # Environment-based Playwright fixtures & teardown hooks
│   ├── pages/                # Page Object Model (POM) classes
│   ├── utils/                # Shared Auth, Type-Safe Data Loaders, and Helpers
│   └── config/               # Environment & runtime configuration loaders
├── tests/
│   ├── ui/                   # UI Test Suites
│   ├── api/                  # API Test Suites
│   ├── websockets/           # WebSocket Test Suites
│   └── unit/                 # Framework Unit Tests (testing wrappers, utils, error handlers)
├── reports/                  # Generated static Allure reports & historical data
├── .gitignore                # Git ignore rules (with framework unit tests commented out)
├── playwright.config.ts      # Root Playwright configuration
├── tsconfig.json             # Strict TypeScript configuration
├── package.json              # Scripts & dependencies
└── README.md                 # Comprehensive QA-friendly documentation
```

### B. Reusable Action Wrapper Layer (UI)
- **No direct Playwright action calls** (e.g., `page.click()`) in tests or Page Objects.
- Build a reusable `UIActions` wrapper class (`src/core/ui/`) for all core actions (`click`, `fill`, `select`, `getText`, `waitForVisible`, etc.).
- **Preserve Native Features:** Wrappers must accept standard Playwright `Locator` and action options so native auto-waiting and retryability are never obscured.
- **Built-in Observability:** Every wrapper method must execute inside a `try/catch` block that:
  - Emits structured step logs.
  - Attaches Playwright traces/screenshots on failure.
  - Categorizes exceptions using the custom Error Architecture.

### C. Custom Error Architecture
Distinguish between automation issues and real product defects:
- `ScriptError`: Thrown for locator timeouts, invalid test data, or framework misconfigurations.
- `FeatureBugError`: Thrown for assertion failures, unexpected HTTP status codes, or broken application state.
- Automatically tag and attach this classification to the test report along with reproduction details.

### D. API & WebSocket Clients
- Dedicated, type-safe API client (`src/core/api/`) and WebSocket client (`src/core/websockets/`).
- Share authentication tokens, base URLs, and type-safe data loaders from `src/utils/` to keep code DRY.
- Include fixture teardown hooks (`src/fixtures/`) for automatic test data cleanup.

### E. Parallel Execution & Cross-Browser Configuration
Configure `playwright.config.ts` with:
- **Parallelism:** `fullyParallel: true` and `workers` dynamically configured to match available CPU cores (with an environment override).
- **Cross-Browser Projects:** Separate projects for `chromium`, `firefox`, and `webkit`.
- **Artifacts:** Retain traces, screenshots, and videos on failure.

### F. Static Historical Reporting (Allure)
- Integrate **Allure Report** without requiring a CI/CD pipeline or manually running `allure serve` after every execution.
- Configure npm scripts / post-test hooks to:
  1. Preserve historical run data (copying `history/` from the previous report into `allure-results/`).
  2. Generate a **static, self-contained Allure HTML report** inside `reports/` that can be opened directly in a browser.
  3. Display pass/fail percentages, test coverage, detailed reproduction steps, and failure categorization (`Script Error` vs. `Feature Bug`).

### G. Framework Unit Tests & `.gitignore`
- Write unit tests in `tests/unit/` to verify the custom UI wrappers, error classification, and data loaders.
- Generate a `.gitignore` file covering `node_modules/`, `allure-results/`, `test-results/`, `.env`, etc.
- **Explicit Requirement:** Include the framework unit test directory in `.gitignore`, but **comment it out** (e.g., `# tests/unit/`).

### H. QA-Friendly Documentation (`README.md`)
The `README.md` must be written clearly for QA engineers (both new and existing) and include:
1. Prerequisites and step-by-step instructions to clone and set up locally.
2. How to run tests (all, single suite, cross-browser, parallel).
3. Step-by-step templates for writing **UI**, **API**, and **WebSocket** tests.
4. How to configure, generate, and view the static historical reports.

---

## 4. Phased Implementation Plan

- **Phase 1: Project Scaffolding & Core Config**
  - Initialize project, `package.json`, `tsconfig.json`, `.gitignore` (with `# tests/unit/` commented out), directory structure, and `playwright.config.ts` (workers + cross-browser projects).
- **Phase 2: Core Infrastructure (Logging, Errors & Data)**
  - Implement structured logger, `ScriptError` / `FeatureBugError` taxonomy, and type-safe environment/data loaders.
- **Phase 3: Reusable UI Wrappers, API & WebSocket Clients**
  - Build `UIActions` wrapper, `ApiClient`, `WebSocketClient`, and shared auth/cleanup fixtures.
- **Phase 4: Reporting Pipeline**
  - Configure Allure reporter, failure categorization mapping, and automated static report generation with history retention.
- **Phase 5: Sample Suites & Framework Unit Tests**
  - Create example Page Objects and sample UI, API, and WebSocket tests.
  - Implement framework unit tests under `tests/unit/`.
- **Phase 6: Documentation & Final Audit**
  - Finalize `README.md` and run a full Maintainer + Reviewer audit across the repository.

---

## 5. Execution Command
**Maintainer Agent:** Acknowledge all roles, rules, and requirements above. Instruct the **Planner** and **Designer** agents to begin **Phase 1: Project Scaffolding & Core Config** now.