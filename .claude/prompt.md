ROLE
You are a senior SDET. Implement automated tests in THIS repository (my Playwright + TypeScript
framework) for the 24 GoCharting L1 monitoring issues listed below. Follow the framework's
conventions exactly.

HARD RULES
1. Use only https://gocharting.com. Never open, call or reference any other website, API or data source.
2. Follow the framework: import { test, expect } from '@fixtures/test'; page objects in src/pages
   extend BasePage (locators only, every action through this.ui, no assertions); register new page
   objects in src/pages/index.ts and src/fixtures/pageFixtures.ts; throw FeatureBugError
   (@core/errors) with a FeatureBugCode for app defects; use test.step for readable reports.
3. No new npm dependencies. No hard-coded credentials: use storageState from env var GC_STORAGE
   (file auth/gocharting.json, add auth/ to .gitignore).
4. Run `npm run typecheck` at the end and fix all errors. Do not change existing tests.

ENVIRONMENT
- Add to .env.example: BASE_URL=https://gocharting.com, START_DEMO_APP=false, GC_STORAGE=,
  SAMPLE_SEC=75, MAX_BAR_DELAY_SEC=10, MAX_LOAD_SEC=45, NCDF_ROUNDS=3, NCDF_AWAY_SEC=60, EXPECTED_DATE=
- Add 3 Playwright projects for these specs with timezoneId Asia/Kolkata, America/New_York,
  Europe/London (testMatch: tests/ui/gocharting/**). All exchange-time logic must use explicit
  exchange time zones (Intl.DateTimeFormat with timeZone), never the browser's.

FACTS ABOUT GOCHARTING (verified live – rely on these)
- Open any symbol directly: /terminal?ticker=<KEY>, e.g. /terminal?ticker=NSE:SPOT:NIFTY.
- Chart is ready when a <canvas> is visible AND document.title contains "@".
  The chart can take up to ~40 s to load (seen on SENSEX) – use a 45 s readiness timeout.
- Tab title shows the live quote: "<price> (<chg>%) @ EXCHANGE:SYMBOL". It updates even in
  background tabs – use it as a tick signal.
- Status badge: element with aria-label starting "Market", values like "Market Open, Real-time",
  "Market Closed, End of day", "Market Open, Real-time, Full market depth".
- Legend: the smallest element whose innerText starts with "O:" and whose parent chain contains
  "C:"; format "O: 1.07863 H: 1.07868 L: 1.07861 C: 1.07863 V: 43 OI: 0 ...". Volume may use K/M
  suffixes and commas. While the mouse is over the chart the legend shows the HOVERED candle –
  always move the mouse to the right toolbar before reading the latest candle.
- Interval: typing digits opens an "Add Custom Interval" dialog; Enter applies it ("1" = 1 min,
  "3" = 3 min). Alt+D switches to Daily. New tabs may open on a 30m chart, so always set the
  interval explicitly.
- Daily candle date: hover the right-most candle; the time axis shows a label like "14 Dec 26".
- A new 1m candle = legend O changes OR V drops versus the previous sample.
- Known cosmetic issue: ~100 images under /assets/logo/ return 403 – allow-list them, report as an
  annotation, never fail on them.
- The "No Candle Data Found" popup is matched with getByText(/No Candle Data Found/i).

SKIP / FAIL RULES (implement as a small helper)
- SKIP (test.skip with a clear reason) when: badge says "Closed"; badge is not "Real-time"
  (End of day) for live-feed checks; a daily check on an End-of-day source runs before 20:00
  exchange time (SENSEX); weekend/pre-open handling for expected daily-bar date.
- FAIL (FeatureBugError) when the market is open with real-time data but: price frozen for
  SAMPLE_SEC, no new 1m candle, new candle later than MAX_BAR_DELAY_SEC after the minute,
  daily bar date != expected, 4xx/5xx from gocharting.com or console/page errors, load >
  MAX_LOAD_SEC, or the popup appears.
- A test with several symbols fails if any live symbol fails; it is skipped only if all are skipped.
- Attach sampled data (title + legend per sample) as JSON on every run.

THE 24 TEST CASES (one test per issue, tag each with @issue-<id> and its kind)

Page load / 404 (kind pageload)
- #101 EURUSD page 404 → OANDAMT:SPOT:EURUSD
- #109 EURUSD 404 → OANDAMT:SPOT:EURUSD, XCHIEF:SPOT:EURUSD
  Steps: listen for responses ≥400 from gocharting.com + console/page errors; open symbol, reload
  2x; assert no real failures, no errors, load ≤ MAX_LOAD_SEC each time.

Live feed (kind feed) – 1m, sample title+legend every 2 s for SAMPLE_SEC
- #103 Exness → EXNESS:SPOT:EURUSD
- #106 XChief → XCHIEF:SPOT:EURUSD
- #110 Binance and MCX → BINANCE:SPOT:BTCUSDT, MCX:FUTURE:SILVERMIC-I
- #111 SILVERMIC-I frozen → MCX:FUTURE:SILVERMIC-I
- #112 SILVERMIC-I frozen (TrueData) → MCX:FUTURE:SILVERMIC-I
- #113 Pepperstone (INVALID_ACCOUNT) → PEPPERSTONEUK:SPOT:EURUSD
  (also fail if any gocharting.com response body contains "INVALID_ACCOUNT")
- #115 EURUSD MT feed → OANDAMT:SPOT:EURUSD
- #118 XChief feed stopped → XCHIEF:SPOT:EURUSD
  Assert: title or legend changed ≥ 2 times; ≥ 1 new 1m candle.

Latency (kind latency) – same as feed, plus timing
- #135 XChief 1m candles not updating → XCHIEF:SPOT:EURUSD
  Assert: new candle detected ≤ MAX_BAR_DELAY_SEC after the minute boundary, and the latest
  candle is the current minute.

Daily candle (kind daily) – exchange tz Asia/Kolkata; Alt+D; read last candle date + legend
- #119, #120, #122, #124 SENSEX → BSE:SPOT:SENSEX (End-of-day source: skip before 20:00 IST)
- #123 NIFTY-1 → NSE:FUTURE:NIFTY-I
- #129 NIFTY-1 and options → NSE:FUTURE:NIFTY-I, NSE:FUTURE:NIFTY26DECFUT
  (make the current-month contract key configurable; options are out of scope for now)
- #130, #132, #139, #144 NSE F&O → NSE:FUTURE:NIFTY-I, NSE:FUTURE:NIFTY26DECFUT
- #138 NIFTY → NSE:SPOT:NIFTY
  Expected date: after 15:30 IST on a weekday = today; before 09:15 = previous trading day;
  weekend = Friday; EXPECTED_DATE env var overrides (holidays). Record the badge as annotation.

No Candle Data Found (kind ncdf)
- #140 → NYMEX:FUTURE:CL1!, NSE:FUTURE:NIFTY-I
- #142 → NYMEX:FUTURE:CL1!, NYMEX:FUTURE:CLF27
  Steps per round (NCDF_ROUNDS): open a second page (about:blank) and bringToFront for
  NCDF_AWAY_SEC; return with bringToFront; expect popup hidden; set 3m, expect hidden; set 1m,
  expect hidden. These run even when the market is closed (history must still load).

FILES TO CREATE
- src/pages/goChartingTerminalPage.ts – page object (openTicker, setIntervalMinutes, setDaily,
  moveMouseOffChart, readLegend, readMarketStatus, readLastCandleDate, noCandlePopup locator)
- src/utils/marketTime.ts – exchange-time helpers (zoned clock, axis-date formatter, expected date)
- src/utils/feedSampler.ts – sampling + new-candle detection + JSON attach
- tests/data/goChartingCases.ts – the 24 cases as typed data (id, title, kind, tickers, exchangeTz)
- tests/ui/gocharting/l1Monitoring.spec.ts – loops over the cases, one test each, with dynamic
  test.setTimeout based on number of tickers and kind
- Update pageFixtures.ts, src/pages/index.ts, .env.example, .gitignore, playwright.config.ts

FINISH
1. Run npm run typecheck and fix errors.
2. Run: npx playwright test tests/ui/gocharting --project="<IST project name>" -g "#101" --headed
   and fix any locator problems you see.
3. Give me a short summary: files changed, how to run all 24, and anything you could not verify.