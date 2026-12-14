ROLE
You are a senior SDET and TypeScript engineer working in THIS repository: my Playwright +
TypeScript automation framework. Add GoChamp automation as a fully isolated module. Do not
change how any existing test, fixture, page object, config or script behaves.

WORK IN TWO PHASES
PHASE 1 – ANALYZE AND PLAN (no file changes). Stop at the end and wait for my "approved".
PHASE 2 – IMPLEMENT exactly the approved plan, then run the no-impact checks.

========================================================================
HARD RULES (apply to both phases)
========================================================================
1. Websites: only https://gocharting.com (GoChamp lives at /apps/challenges/*). No other site,
   API, data source or third-party reference.
2. Don't touch existing code. Do NOT modify, move, rename, reformat or delete any existing
   file in src/, tests/, scripts/, demo-app/ or playwright.config.ts. The only existing
   files you may change, and only by ADDING lines, are: package.json (new scripts),
   tsconfig.json (new include entry, plus a path alias if needed), .env.example (new
   variables), .gitignore (auth/).
3. Architecture: follow the framework's own patterns. Do not invent a parallel style.
   - Import test/expect from the framework's fixture chain (extend it, never replace it).
   - Page objects extend BasePage: locators only, every action through this.ui, no
     assertions, override readyMarker().
   - Defects → FeatureBugError (@core/errors) with the most specific FeatureBugCode;
     test-script problems → ScriptError. Never throw bare Error for app defects.
   - Logging through the framework logger; failure screenshots, traces and attachments
     through the existing mechanisms.
   - Use test.step for readable reports and tags for filtering.
4. Coding practice: strict TypeScript (no `any`, no @ts-ignore, no non-null assertions
   without a guard); small single-purpose functions; no duplicated logic (shared helpers);
   named constants, no magic numbers; config from environment variables with validated
   defaults; JSDoc on public functions; no fixed sleeps where a web-first wait works (a
   timed sampling loop is allowed, with the interval in a constant); deterministic, with
   no cross-test state.
5. Secrets: no credentials in code. The login comes from a storageState file named in
   GOCHAMP_STORAGE (auth/gochamp.json, git-ignored).
6. No new npm dependencies unless you prove the framework can't do the job. If so, list
   it as a question in the plan.

========================================================================
CONTEXT – WHAT IS ALREADY KNOWN (verified live on gocharting.com)
========================================================================
GoChamp = GoCharting's weekly CME futures trading challenge, at gocharting.com/apps/challenges/.
Pages (all HTTP 200, < 0.25 s, no console errors on 14 Dec 2026):
  /apps/challenges/all, /dashboard, /leaderboard, /tv, /faq
Known cosmetic issue: /fonts/satoshi-latin-500-normal.woff2 and
/fonts/inter-latin-wght-normal.woff2 return 403 on every GoChamp page → allow-list them and
report as an annotation, never a failure.
The GoChamp trading chart (MGC1!, MES1!, footprint/order flow) opens ONLY for an account with
an active challenge. Dashboard without one shows "No active Challenge".
Chart facts from the GoCharting terminal (expect GoChamp to reuse the same chart component;
verify in Phase 1 if an active-challenge login is available, otherwise mark as an assumption):
  - Ready: <canvas> visible AND document.title contains "@" ("<price> (<chg>%) @ EXCH:SYM").
  - Status badge: element with aria-label starting "Market" (e.g. "Market Open, Real-time",
    "Market Open, End of day", "Market Closed, ...").
  - Legend: smallest element whose text starts "O:" whose parent chain contains "C:";
    "O: … H: … L: … C: … V: …" (V may use K/M suffix, commas). Shows the HOVERED candle
    while the mouse is over the chart → move the mouse to the right toolbar before reading.
  - Interval: type digits then Enter ("1" = 1 min, "3", "5"); Alt+D = Daily. New tabs may open
    on 30m, so always set the interval explicitly.
  - New 1m candle = legend O changes OR V drops vs the previous sample.
  - Charts can take up to ~40 s to load → readiness timeout 45 s.

========================================================================
SCOPE – TESTS TO BUILD
========================================================================
G-01 GoChamp page smoke (runs today, no challenge needed), tags @gochamp @smoke
  For each page above: HTTP 200, main content visible, load ≤ GOCHAMP_MAX_LOAD_SEC,
  no console/page errors, no 4xx/5xx from gocharting.com except the allow-listed fonts.

#105 Chart stays blank (MGC1!, MES1!), tags @gochamp @render
  Loading indicator gone within 10 s; candles drawn (legend readable); live trades panel
  gains rows within 60 s; chart redraws after 1m → 5m → 1m.

#117 Order-flow / cluster gap (MES1!), tags @gochamp @orderflow
  Footprint is canvas-drawn → capture the order-flow data the page receives (websocket
  frames via page.on('websocket') / framereceived, or HTTP responses). Over the last 30 min,
  every minute with candle volume > 0 must have footprint data, and the footprint must
  update live within 60 s. The message format is unknown: in Phase 1 describe how you will
  discover it; in Phase 2 implement behind a small parser interface so the format can be
  swapped without touching the test.

#127, #128 (MGC1!), #133 (MES1!), #143 (MGC1! + MES1!) Delay, tags @gochamp @latency
  1m chart; sample title + legend every 2 s for GOCHAMP_SAMPLE_SEC (75); fail if price
  frozen, no new candle, or a new candle starts > MAX_BAR_DELAY_SEC (10) after the minute;
  optional cross-check vs the same symbol on /terminal?ticker=<KEY> within a tolerance.

Tickers: COMEX:FUTURE:MGC1!, CME:FUTURE:MES1! (configurable via GOCHAMP_SYMBOLS).

SKIP / FAIL RULES (one small, unit-tested helper)
- SKIP: no active challenge (detect from the dashboard "No active Challenge" or the chart
  being unreachable); outside CME hours or in the CME daily break (17:00–18:00
  America/New_York, Mon–Thu); badge not "Real-time". Always use explicit exchange time
  zones via Intl, never the machine's.
- FAIL (FeatureBugError): market open + real-time, but blank chart, frozen price, late or
  missing candle, order-flow gap, page 4xx/5xx (except the allow-list) or console errors.
- Multi-symbol test: fail if any live symbol fails; skip only if all symbols are skipped.
- Attach sampled data (JSON) on every run.

========================================================================
ISOLATION DESIGN (target structure; adjust names to the repo's conventions)
========================================================================
playwright.gochamp.config.ts    NEW – testDir './gochamp', baseURL https://gocharting.com,
                                no webServer, storageState from GOCHAMP_STORAGE, reporters
                                and trace/screenshot/video settings mirroring the main config,
                                projects with timezoneId Asia/Kolkata, America/New_York,
                                Europe/London
gochamp/                        NEW – specs only (smoke, chartRender, orderFlow, delay)
src/pages/gochamp/              NEW – ChallengesPage, DashboardPage(GoChamp), GoChampChartPage
src/fixtures/gochampTest.ts     NEW – extends the framework's test with GoChamp page objects
                                (do NOT edit pageFixtures.ts or src/pages/index.ts)
src/utils/marketData/           NEW – marketStatus, legendReader, feedSampler, exchangeTime,
                                orderFlowParser (interface + default implementation)
tests/unit/gochamp/ ... ONLY if the existing unit project picks up tests/unit/** — otherwise
                                put helper unit tests in gochamp/unit/ under the new config.
                                Decide in Phase 1 and explain why.
package.json                    + "test:gochamp" (via scripts/reportRunner.mjs with
                                -c playwright.gochamp.config.ts if the runner supports it;
                                otherwise explain) and "test:gochamp:smoke"
tsconfig.json                   + include "gochamp/**/*.ts"
.env.example                    + GOCHAMP_STORAGE, GOCHAMP_SYMBOLS, GOCHAMP_SAMPLE_SEC,
                                GOCHAMP_MAX_LOAD_SEC, MAX_BAR_DELAY_SEC
.gitignore                      + auth/

========================================================================
PHASE 1 OUTPUT (then STOP)
========================================================================
1. Framework analysis: structure, fixture chain, BasePage contract, error classes and
   codes, logger, config loading, reporter runner, Playwright projects, tsconfig paths,
   how testDir/testMatch decide which files each npm script runs.
2. Impact analysis: confirm that nothing under gochamp/ or the new config can be picked up
   by any existing npm script or project. Quote the config lines that prove it.
3. Locator strategy table for GoChamp pages and the chart (element | locator | confidence |
   how verified). Mark anything not yet verifiable without an active challenge.
4. Test design for G-01, #105, #117, #127/128/133/143 (steps, assertions, skip rules,
   timeouts, data attached).
5. File-by-file plan (new vs changed, with the exact lines added to existing files).
6. Risks and open questions (GoChamp chart URL; footprint message format; whether an
   active challenge also gives real-time CME on /terminal).
End with: "Waiting for approval before implementing." and STOP.

========================================================================
PHASE 2 – DEFINITION OF DONE
========================================================================
1. Before writing code, record the baseline: `npx playwright test --list` count and
   `npm run typecheck` output.
2. Implement the approved plan.
3. No-impact checks (show the outputs):
   - `npx playwright test --list` → same count as the baseline
   - `npm run typecheck` → no new errors
   - `git diff --stat` → only the new files plus the additive lines in the 4 allowed files
   - `npm run test:gochamp -- --grep @smoke` → G-01 runs (passes, or fails with a real reason)
   - The chart tests skip cleanly with "No active GoChamp challenge" when none exists
4. Summary: files added, lines added to existing files, how to run, what was verified live
   vs assumed, and the next step once a challenge is active (run with --headed and confirm
   the locators).