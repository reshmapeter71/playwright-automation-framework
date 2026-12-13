import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALLURE_RESULTS_DIR = path.join(PROJECT_ROOT, 'allure-results');
const ALLURE_REPORT_DIR = path.join(PROJECT_ROOT, 'allure-report');
const REPORTS_DIR = path.join(PROJECT_ROOT, 'reports');
const REPORTS_HISTORY_DIR = path.join(REPORTS_DIR, 'history');
const REPORTS_INDEX_HTML = path.join(REPORTS_DIR, 'index.html');
const REPORTS_GITKEEP = path.join(REPORTS_DIR, '.gitkeep');

/**
 * Ensures the `reports/` directory and `reports/.gitkeep` marker exist.
 */
function ensureReportsGitkeep() {
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  if (!fs.existsSync(REPORTS_GITKEEP)) {
    fs.writeFileSync(REPORTS_GITKEEP, '');
  }
}

/**
 * Checks whether a directory exists and contains at least one file recursively.
 *
 * @param {string} dirPath - Directory path to inspect.
 * @returns {boolean} True when at least one file exists under `dirPath`.
 */
function directoryHasFiles(dirPath) {
  if (!fs.existsSync(dirPath)) {
    return false;
  }

  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  return entries.some((entry) =>
    entry.isDirectory() ? directoryHasFiles(path.join(dirPath, entry.name)) : entry.isFile(),
  );
}

/**
 * Checks whether `allure-results/` exists and contains at least one `*-result.json` file.
 *
 * @returns {boolean} True when Allure result files are present.
 */
function hasAllureResultFiles() {
  if (!fs.existsSync(ALLURE_RESULTS_DIR)) {
    return false;
  }

  const entries = fs.readdirSync(ALLURE_RESULTS_DIR, { withFileTypes: true });
  return entries.some((entry) => entry.isFile() && entry.name.endsWith('-result.json'));
}

/**
 * Invokes `allure-commandline` with the given arguments and awaits completion.
 *
 * @param {string[]} args - Arguments passed to the Allure CLI.
 * @returns {Promise<void>} Resolves when Allure exits with code 0; rejects otherwise.
 */
function runAllure(args) {
  const allure = require('allure-commandline');
  return new Promise((resolve, reject) => {
    const child = allure(args);

    child.on('error', (error) => {
      reject(error);
    });

    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Allure CLI exited with code ${code ?? 1} for args: ${args.join(' ')}`));
      }
    });
  });
}

/**
 * Spawns the Playwright Test CLI safely across platforms with `shell: false`.
 *
 * @param {string[]} playwrightArgs - Additional arguments passed to `playwright test`.
 * @returns {Promise<number>} Exit code of the Playwright process (`1` if terminated by signal).
 */
function runPlaywright(playwrightArgs) {
  const playwrightCliPath = require.resolve('@playwright/test/cli');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [playwrightCliPath, 'test', ...playwrightArgs], {
      cwd: PROJECT_ROOT,
      stdio: 'inherit',
      shell: false,
    });

    child.on('error', (error) => {
      reject(error);
    });

    child.on('close', (code) => {
      resolve(code ?? 1);
    });
  });
}

/**
 * Prepares `allure-results/` for a fresh run and restores prior report history if available.
 */
export function prepare() {
  fs.rmSync(ALLURE_RESULTS_DIR, { recursive: true, force: true });
  fs.mkdirSync(ALLURE_RESULTS_DIR, { recursive: true });
  ensureReportsGitkeep();

  if (directoryHasFiles(REPORTS_HISTORY_DIR)) {
    fs.cpSync(REPORTS_HISTORY_DIR, path.join(ALLURE_RESULTS_DIR, 'history'), { recursive: true });
  }
}

/**
 * Generates both updated Allure history (`reports/history/`) and a self-contained
 * single-file HTML report (`reports/index.html`) when result files exist.
 *
 * @returns {Promise<void>}
 */
export async function generate() {
  if (!hasAllureResultFiles()) {
    console.log('[report] No Allure result files found in allure-results; skipping report generation.');
    return;
  }

  ensureReportsGitkeep();

  // Pass A: Compute trend/history data in intermediate allure-report/ and sync to reports/history/.
  await runAllure(['generate', ALLURE_RESULTS_DIR, '--clean', '-o', ALLURE_REPORT_DIR]);

  const generatedHistoryDir = path.join(ALLURE_REPORT_DIR, 'history');
  if (fs.existsSync(generatedHistoryDir)) {
    fs.rmSync(REPORTS_HISTORY_DIR, { recursive: true, force: true });
    fs.cpSync(generatedHistoryDir, REPORTS_HISTORY_DIR, { recursive: true });
  }

  // Pass B: Build static self-contained single-file HTML into a temporary directory.
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-allure-single-'));
  try {
    await runAllure(['generate', ALLURE_RESULTS_DIR, '--single-file', '--clean', '-o', stagingDir]);
    fs.copyFileSync(path.join(stagingDir, 'index.html'), REPORTS_INDEX_HTML);
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }

  ensureReportsGitkeep();
}

/**
 * Prepares Allure state, executes Playwright tests, and always attempts report generation.
 * Preserves Playwright's exit code on test failure without masking errors.
 *
 * @param {string[]} playwrightArgs - Arguments forwarded to Playwright `test`.
 * @returns {Promise<number>} Process exit code per contract.
 */
export async function run(playwrightArgs) {
  prepare();

  let pwExitCode = 1;
  let generateFailed = false;

  try {
    pwExitCode = await runPlaywright(playwrightArgs);
  } finally {
    try {
      await generate();
    } catch (error) {
      generateFailed = true;
      console.error('[report] Failed to generate Allure report:', error);
    }
  }

  if (pwExitCode !== 0) {
    return pwExitCode;
  }

  return generateFailed ? 1 : 0;
}

/**
 * Cleans generated Allure directories and report outputs while preserving `reports/.gitkeep`.
 *
 * @param {string[]} args - Optional flags (`--keep-history`).
 */
export function clean(args) {
  const keepHistory = args.includes('--keep-history');

  fs.rmSync(ALLURE_RESULTS_DIR, { recursive: true, force: true });
  fs.rmSync(ALLURE_REPORT_DIR, { recursive: true, force: true });

  if (fs.existsSync(REPORTS_DIR)) {
    for (const entry of fs.readdirSync(REPORTS_DIR)) {
      if (entry === '.gitkeep') {
        continue;
      }
      if (keepHistory && entry === 'history') {
        continue;
      }
      fs.rmSync(path.join(REPORTS_DIR, entry), { recursive: true, force: true });
    }
  }

  ensureReportsGitkeep();
}

/**
 * Prints the `file://` URL of `reports/index.html` and launches it in the OS default browser.
 *
 * @returns {number} Exit code (`0` on success, `1` if `reports/index.html` is missing).
 */
export function openReport() {
  if (!fs.existsSync(REPORTS_INDEX_HTML)) {
    console.error('Report not found at reports/index.html. Run "npm run report:generate" or "npm test" first.');
    return 1;
  }

  console.log(pathToFileURL(REPORTS_INDEX_HTML).href);

  let command;
  let commandArgs;

  if (process.platform === 'win32') {
    command = 'cmd';
    commandArgs = ['/c', 'start', '', REPORTS_INDEX_HTML];
  } else if (process.platform === 'darwin') {
    command = 'open';
    commandArgs = [REPORTS_INDEX_HTML];
  } else {
    command = 'xdg-open';
    commandArgs = [REPORTS_INDEX_HTML];
  }

  const child = spawn(command, commandArgs, {
    detached: true,
    stdio: 'ignore',
    shell: false,
  });
  child.unref();

  return 0;
}

/**
 * Prints concise CLI usage instructions to stderr.
 */
function printUsage() {
  console.error(
    [
      'Usage: node scripts/reportRunner.mjs <command> [...args]',
      '',
      'Commands:',
      '  prepare                Reset allure-results/ and restore reports/history/',
      '  generate               Generate reports/history/ and single-file reports/index.html',
      '  run [...pwArgs]        Run prepare, Playwright test CLI, and generate',
      '  clean [--keep-history] Remove allure-results/, allure-report/, and reports/ outputs',
      '  open                   Open reports/index.html in the default browser',
    ].join('\n'),
  );
}

/**
 * CLI entrypoint.
 *
 * @returns {Promise<number>} Exit code for the process.
 */
async function main() {
  const [command, ...args] = process.argv.slice(2);

  switch (command) {
    case 'prepare':
      prepare();
      return 0;
    case 'generate':
      await generate();
      return 0;
    case 'run':
      return await run(args);
    case 'clean':
      clean(args);
      return 0;
    case 'open':
      return openReport();
    default:
      printUsage();
      return 1;
  }
}

const isEntrypoint =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main()
    .then((exitCode) => {
      process.exit(exitCode);
    })
    .catch((error) => {
      console.error('[report] Unexpected error:', error);
      process.exit(1);
    });
}
