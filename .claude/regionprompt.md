ROLE
You are a senior SDET working in THIS repository: my Playwright + TypeScript automation
framework. Add browser-level region simulation so any test can run "as if" from Mumbai, Delhi,
London or New York, controlled from the .env file. Do not change how any existing test,
fixture, page object, config or script behaves.

WORK IN TWO PHASES
PHASE 1 – ANALYZE AND PLAN. Read only, no file changes. End with the plan and STOP until I
          reply "approved".
PHASE 2 – IMPLEMENT the approved plan, then run the verification checks and report.

========================================================================
SCOPE (agreed – keep it simple)
========================================================================
Browser level only, using Playwright's built-in context options. No proxies, VPNs, Tor, cloud
grids or paid services. Per region, set:
  - geolocation {latitude, longitude, accuracy}
  - permissions ['geolocation'] (granted for the app's origin)
  - timezoneId
  - locale (drives navigator.language and Intl formatting)
  - optional extra header Accept-Language matching the locale

Regions (data, not code – keep them in one typed table):
  mumbai   19.0760,  72.8777   Asia/Kolkata       en-IN
  delhi    28.6139,  77.2090   Asia/Kolkata       en-IN
  london   51.5074,  -0.1278   Europe/London      en-GB
  newyork  40.7128, -74.0060   America/New_York   en-US

IMPORTANT LIMIT (document it in code comments and the README): this does NOT change the
machine's IP address. Anything the server decides from the IP (country pricing, data
entitlements, geo-blocking) will still see the real location. Tests must only assert things
the browser decides (displayed time/date, number/date formats, location prompts, anything
that reads navigator.geolocation / Intl / navigator.language).

========================================================================
ENV CONTROL
========================================================================
GEO_REGIONS=                 # comma list, e.g. mumbai,london,newyork ; empty = feature off
GEO_BASE_PROJECT=chromium    # which existing project's settings the region projects copy
GEO_ACCURACY_METERS=50
Behaviour:
- GEO_REGIONS empty or missing → NO region projects are created; the framework behaves
  exactly as today.
- Unknown region name → fail fast at config load with a clear message listing valid names
  (use the framework's existing config-error style, e.g. ScriptError/CONFIG_INVALID).
- Each listed region becomes its own Playwright project named "geo-<region>" that copies
  GEO_BASE_PROJECT's `use`/testDir/testMatch and adds the region options.
- Region projects run only tests tagged @geo by default (grep), so existing tests aren't
  duplicated; GEO_ALL_TESTS=true runs the base project's whole suite per region.

========================================================================
HARD RULES
========================================================================
1. Don't break existing code. Do NOT modify, rename, move or reformat existing files except, by
   ADDING lines only:
     - playwright.config.ts → append `...buildGeoProjects(baseProjects)` (or an equivalent
       single additive line) to the projects array; nothing else changes
     - .env.example → a commented "Geo regions" block with the 3 variables
     - package.json → scripts "test:geo" and "test:geo:list"
   Do NOT edit envConfig.ts or existing fixtures/pages/utils; the geo config has its own loader.
2. Follow the framework's architecture: path aliases (@config, @core, @utils, @fixtures),
   strict TypeScript (no any / ts-ignore), JSDoc on exports, named constants, pure functions
   for config building (unit-testable), framework logger for messages, ScriptError for
   configuration problems.
3. No new npm dependencies.
4. Only gocharting.com may be used in any example or check test.

========================================================================
TARGET DESIGN (refine in Phase 1)
========================================================================
src/config/geo/
├─ geoRegions.ts        typed, readonly region table (name, label, lat, lon, timezoneId, locale)
├─ geoConfig.ts         loadGeoConfig(env): validated GEO_* settings
├─ buildGeoProjects.ts  pure function: (baseProjects, geoConfig) → extra Playwright projects
└─ index.ts
src/fixtures/geoTest.ts (optional) – exposes `region` info to tests (name, expected tz/locale)
                         by extending the framework's test; existing fixture files untouched
tests/geo/regionSanity.spec.ts  @geo – one sanity test per region:
   - navigator.geolocation.getCurrentPosition returns the region's coordinates (±0.01)
   - Intl.DateTimeFormat().resolvedOptions().timeZone === region.timezoneId
   - navigator.language starts with region.locale
   - open https://gocharting.com/terminal?ticker=NSE:SPOT:NIFTY and check the chart's clock
     label (bottom bar, e.g. "21:44:10 (UTC+05:30)") shows the region's UTC offset
tests/unit/geo/buildGeoProjects.spec.ts – empty env → []; valid list → N projects with the
   right options; unknown region → ScriptError; base project settings preserved

========================================================================
PHASE 1 OUTPUT (then STOP)
========================================================================
1. How projects are defined today (names, testDir/testMatch, use), how reportRunner.mjs
   passes --project, and where the additive line will go.
2. Proof that with GEO_REGIONS empty nothing changes (quote the code path).
3. Final file list, function signatures, and the exact lines added to existing files.
4. How the GoCharting clock-label check will locate the label (locator + fallback).
5. Risks/open questions (max 5).
End with "Waiting for approval before implementing." and STOP.

========================================================================
PHASE 2 – DEFINITION OF DONE (show outputs)
========================================================================
1. Baseline first: `npx playwright test --list` count and `npm run typecheck`.
2. Implement.
3. With GEO_REGIONS empty: --list count identical to baseline; typecheck clean.
4. With GEO_REGIONS=mumbai,delhi,london,newyork: `npm run test:geo:list` shows
   geo-mumbai, geo-delhi, geo-london, geo-newyork running only @geo tests;
   `npm run test:geo` → all region sanity tests pass.
5. `git diff --stat` → only new files + the additive lines in the 3 allowed files.
6. Short summary: how to add a new region (one row in geoRegions.ts) and how to tag a test @geo.