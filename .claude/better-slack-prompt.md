ROLE
You are a senior SDET and TypeScript engineer working in THIS repository: my Playwright +
TypeScript automation framework. Add a Slack notification feature that posts ONE summary
message to Slack when a test run has failures. It is switched on and off from the .env file
and must not change how any existing feature, module, function or test behaves.

WORK IN TWO PHASES
PHASE 1 – ANALYZE AND PLAN. Read only, no file changes. End with the plan and STOP until I
          reply "approved".
PHASE 2 – IMPLEMENT exactly the approved plan, then run the verification checks and report.

========================================================================
DESIGN DECISIONS (already agreed – do not change them; raise concerns as questions)
========================================================================
1. Transport: Slack Incoming Webhook only (one URL, one channel). No bot token, no file
   uploads, no threads.
2. Timing: ONE summary message after the whole run ends (onEnd). No per-test messages.
3. Hook point: a custom Playwright Reporter registered in playwright.config.ts. No changes
   to tests, fixtures, page objects or core modules.
4. Env controls (only these two for now):
     SLACK_NOTIFY_ENABLED=false   (true|false; default false when missing or invalid)
     SLACK_WEBHOOK_URL=           (https://hooks.slack.com/... ; secret, never logged)
5. Retries: a test counts as FAILED only if its final attempt failed (status failed or
   timedOut and not expected). Tests that failed then passed on retry are "flaky": counted in
   the totals, not listed. Interrupted runs: report as interrupted, still one message.
6. Per-failure detail: title path (describe › test), project name, category (Feature Bug /
   Script Error / Unclassified), error code, FIRST line of the error message (secrets
   masked, max ~200 chars), file:line.
7. Slack failures never affect the run: POST with a 5 s timeout, retry twice (backoff 1 s,
   2 s) on network errors, HTTP 429 or 5xx; then log ONE warning through the framework logger.
   Never throw out of the reporter and never change the exit code.
8. Success: send nothing when everything passes. BUT design for a future
   SLACK_NOTIFY_ON_SUCCESS flag: the message builder must already support a "passed" run, and
   the send decision must live in ONE pure function, shouldNotify(summary, config), so adding
   success messages later means one env variable and one condition.

========================================================================
HARD RULES
========================================================================
1. No breaking changes. Do NOT modify, move, rename or reformat any existing file except
   these two, by ADDING lines only:
     - playwright.config.ts → one new entry at the END of the existing `reporter` array
     - .env.example         → a commented "Slack notifications" block with the 2 variables
   Do NOT edit src/config/envConfig.ts or any existing config/loader; Slack config gets its
   own loader. Do NOT edit existing fixtures, errors, logger, utils or scripts.
2. Off means invisible: with SLACK_NOTIFY_ENABLED unset or false, the reporter must do no
   network calls, print nothing and allocate nothing significant. Existing runs must be
   byte-for-byte identical in behaviour and exit code.
3. Reuse, don't duplicate: use the framework's existing pieces, verified in this repo:
   - Error classification already written on each test by src/core/errors/errorReporter.ts:
       annotation type 'error_category' → description "Feature Bug" | "Script Error"
       annotation type 'error_code'     → description e.g. "ASSERTION_FAILED"
     Fallback: attachment named 'error-classification.json' (written by
     src/fixtures/frameworkFixtures.ts). Read from the TestResult/TestCase as Playwright
     exposes them in the installed version (check result.annotations vs test.annotations).
     Do not re-classify errors yourself.
   - Secret masking: maskStringSecrets / maskSensitiveData from src/utils/sanitization.ts.
   - Logging: the framework logger (src/core/logger, createLogger) – no console.log.
   - Config parsing helpers in src/config (e.g. parseBoolean) if they're exported and suitable.
   Use the tsconfig path aliases (@core, @utils, @config) exactly as the rest of the code does.
   If a reporter file can't resolve aliases at Playwright load time, explain and use
   relative imports for that file only.
4. Coding practice:
   - Strict TypeScript: no `any`, no @ts-ignore, no unchecked non-null assertions; explicit
     return types on exported functions; readonly types for data passed around.
   - Single responsibility: config loading, result collection, message building and HTTP
     sending in separate modules. Message building is a PURE function (unit-testable, no I/O).
   - No new npm dependencies: use Node's global fetch (Node 18+) with AbortController for
     the timeout.
   - Named constants for limits (timeout, retries, backoff, max failures listed = 15 with
     "…and N more", max error length, Slack block text limit 3000 chars).
   - JSDoc on every exported symbol, matching the style of the existing src/core modules.
   - Never log or include SLACK_WEBHOOK_URL in messages, errors or attachments; mask it.
   - Deterministic output: failures sorted by project then title path.
   - Follow the existing lint/format conventions (look at neighbouring files).
5. Only these sources of truth: this repo and Slack's public Incoming Webhook / Block Kit
   format. Don't invent framework APIs: open the files and confirm before using them.

========================================================================
TARGET DESIGN (refine in Phase 1, keep the boundaries)
========================================================================
src/core/notifications/
├─ notifications.types.ts  RunSummary, FailedTestInfo, SlackConfig, RunStatus
│                          ('passed' | 'failed' | 'timedout' | 'interrupted')
├─ slackConfig.ts          loadSlackConfig(env = process.env): SlackConfig
│                          – enabled only if SLACK_NOTIFY_ENABLED === true AND a valid
│                            https://hooks.slack.com/ URL; otherwise enabled=false + a reason
├─ resultCollector.ts      class collecting onTestEnd results; keeps the FINAL attempt per
│                          test id; computes passed/failed/flaky/skipped/duration;
│                          extracts category, code, first error line, file:line
├─ messageBuilder.ts       buildSlackMessage(summary, meta): SlackWebhookPayload (Block Kit:
│                          header, totals line, one section per failure, context line with
│                          TEST_ENV, projects, duration, CI build URL if CI vars exist)
├─ notificationPolicy.ts   shouldNotify(summary, config): boolean (failures only for now)
├─ webhookClient.ts        postToWebhook(url, payload, opts): Promise<PostResult> –
│                          timeout, 2 retries with backoff, never throws
├─ slackReporter.ts        default export class implementing Reporter
│                          (onBegin, onTestEnd, onEnd); no-op when disabled;
│                          printsToStdio() → false
└─ index.ts                public exports

tests/unit/notifications/   (picked up by the existing 'unit' project: testDir ./tests/unit)
├─ slackConfig.spec.ts        enabled/disabled matrix, invalid URL, missing vars
├─ resultCollector.spec.ts    retries → final status, flaky counting, category/code
│                             extraction, fallback to attachment, unclassified
├─ messageBuilder.spec.ts     totals, ordering, truncation ("…and N more"), masking,
│                             3000-char limit, "passed" variant for future use
├─ notificationPolicy.spec.ts failures → true, all passed → false, disabled → false
└─ webhookClient.spec.ts      success, 5xx then success, timeout, 429, never throws
                              (stub global fetch; no real network)

playwright.config.ts  + ['./src/core/notifications/slackReporter.ts']  (last reporter entry)
.env.example          + # Slack notifications (failed runs only)
                        # SLACK_NOTIFY_ENABLED=false
                        # SLACK_WEBHOOK_URL=
README.md             (optional, ask first) + short "Slack notifications" section

Message shape (failed run):
  ❌ Playwright run failed – <TEST_ENV>
  42 passed · 2 failed · 1 flaky · 2 skipped · 4m 12s
  • Login › rejects bad password  (chromium)
    Feature Bug · ASSERTION_FAILED
    expected "Invalid credentials", received ""
    tests/ui/login.spec.ts:42
  <context: projects run · CI build link if available>

========================================================================
PHASE 1 OUTPUT (then STOP)
========================================================================
1. Framework analysis: reporter array and how reportRunner.mjs invokes Playwright (does
   each npm script load playwright.config.ts? Will the new reporter run for test:ui,
   test:api, test:ws and test:unit, and should it skip unit-only runs? Propose); how
   annotations reach the reporter in the installed Playwright version; logger and
   sanitization APIs you'll reuse; path-alias resolution inside reporters; Node version.
2. Impact analysis: list every existing file you will touch (expected: only
   playwright.config.ts and .env.example) with the exact lines added, and prove that with
   Slack disabled nothing changes at runtime.
3. Final module design (the tree above, adjusted), public function signatures, data types.
4. Edge cases and how each is handled: no tests run; all skipped; worker crash /
   interrupted run (Ctrl+C); globalSetup failure; same test in several projects; very long
   error messages / ANSI colour codes in errors; non-ASCII titles; 100+ failures; webhook
   returns 4xx (bad URL) vs 5xx/429; running in CI vs local.
5. Test plan: unit tests above, plus a manual check with a deliberately failing test.
6. Open questions for me (max 5).
End with: "Waiting for approval before implementing." and STOP.

========================================================================
PHASE 2 – DEFINITION OF DONE
========================================================================
1. Baseline BEFORE coding: record `npx playwright test --list` count, `npm run typecheck`
   result and `npm run test:unit` result.
2. Implement the approved plan.
3. Verification (show outputs):
   - npm run typecheck → no new errors
   - npm run test:unit → existing unit tests unchanged + new notification tests pass
   - npx playwright test --list → baseline count + only the new unit specs
   - git diff --stat → new files + additive lines in playwright.config.ts and .env.example only
   - With SLACK_NOTIFY_ENABLED=false: a normal run prints nothing new, same exit code
   - With SLACK_NOTIFY_ENABLED=true and an invalid URL: one warning, run unaffected
   - With a real webhook and one deliberately failing test (then revert that test):
     exactly one Slack message in the agreed format
4. Summary: files added, lines added to existing files, how to enable, sample message,
   and the exact change needed later to add SLACK_NOTIFY_ON_SUCCESS.