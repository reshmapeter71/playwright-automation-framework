/**
 * Typed accessors for the sample test data.
 *
 * `loadEnvData('accounts')` resolves `tests/data/accounts.<TEST_ENV>.json` first (e.g.
 * `accounts.qa.json` when TEST_ENV=qa) and falls back to `tests/data/accounts.json`.
 * Add an environment-specific file only when that environment needs different data.
 *
 * Real secrets: do NOT commit them. Override via environment variables (TEST_USERNAME /
 * TEST_PASSWORD), which take precedence over the JSON values below.
 */
import { loadEnvData } from '@utils/index';
import {
  isAccountsData,
  isUsersData,
  type AccountsData,
  type UsersData,
} from './schemas';

/** Loads login accounts for the active TEST_ENV, applying env-var overrides. */
export function getAccounts(): AccountsData {
  const data = loadEnvData<AccountsData>('accounts', { validator: isAccountsData });
  const username = process.env.TEST_USERNAME?.trim();
  const password = process.env.TEST_PASSWORD;

  if (!username && !password) {
    return data;
  }

  return {
    ...data,
    validUser: {
      ...data.validUser,
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
    },
  };
}

/** Loads user payloads used by the API create/update samples. */
export function getUsersData(): UsersData {
  return loadEnvData<UsersData>('users', { validator: isUsersData });
}

/**
 * Makes an email unique per test run so parallel workers never collide on the same record.
 *
 * @param email - Base email, e.g. `grace@example.com`.
 * @returns e.g. `grace+w3-1733900000000@example.com`.
 */
export function uniqueEmail(email: string): string {
  const [local, domain] = email.split('@');
  const suffix = `${process.env.TEST_WORKER_INDEX ?? '0'}-${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
  return `${local}+w${suffix}@${domain}`;
}
