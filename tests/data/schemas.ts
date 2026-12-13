/**
 * Type definitions + runtime type guards for the sample test data and API payloads.
 *
 * Why guards? `loadEnvData` / `api.get({ validator })` run them at runtime, so a broken data file
 * fails fast as a `ScriptError` (DATA_VALIDATION_FAILED), and an API returning the wrong shape
 * fails as a `FeatureBugError` (CONTRACT_MISMATCH), instead of an obscure `undefined` later on.
 */
import { isPlainObject } from '@utils/index';

/* -------------------------------- Test data files (tests/data) ------------------------------- */

/** A login account used by UI and API tests. */
export interface TestAccount {
  readonly username: string;
  readonly password: string;
  readonly displayName: string;
}

/** Shape of `tests/data/accounts[.<env>].json`. */
export interface AccountsData {
  readonly validUser: TestAccount;
  readonly invalidUser: Pick<TestAccount, 'username' | 'password'>;
}

/** Payload used to create a user through the API. */
export interface NewUserPayload {
  readonly name: string;
  readonly email: string;
  readonly role: UserRole;
}

/** Shape of `tests/data/users[.<env>].json`. */
export interface UsersData {
  readonly newUsers: readonly NewUserPayload[];
}

/* --------------------------------------- API contracts --------------------------------------- */

/** Roles accepted by the demo API. */
export type UserRole = 'admin' | 'editor' | 'viewer';

/** A user resource as returned by `GET /users/:id`. */
export interface User {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: UserRole;
}

/** Paginated list response returned by `GET /users`. */
export interface UserList {
  readonly data: readonly User[];
  readonly total: number;
}

/* -------------------------------------------- Guards ------------------------------------------ */

const USER_ROLES: readonly string[] = ['admin', 'editor', 'viewer'];

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

export function isUserRole(value: unknown): value is UserRole {
  return typeof value === 'string' && USER_ROLES.includes(value);
}

export function isTestAccount(value: unknown): value is TestAccount {
  return (
    isPlainObject(value) &&
    isNonEmptyString(value.username) &&
    isNonEmptyString(value.password) &&
    isNonEmptyString(value.displayName)
  );
}

export function isAccountsData(value: unknown): value is AccountsData {
  return (
    isPlainObject(value) &&
    isTestAccount(value.validUser) &&
    isPlainObject(value.invalidUser) &&
    isNonEmptyString(value.invalidUser.username) &&
    isNonEmptyString(value.invalidUser.password)
  );
}

export function isNewUserPayload(value: unknown): value is NewUserPayload {
  return (
    isPlainObject(value) &&
    isNonEmptyString(value.name) &&
    isNonEmptyString(value.email) &&
    isUserRole(value.role)
  );
}

export function isUsersData(value: unknown): value is UsersData {
  return (
    isPlainObject(value) &&
    Array.isArray(value.newUsers) &&
    value.newUsers.length > 0 &&
    value.newUsers.every(isNewUserPayload)
  );
}

export function isUser(value: unknown): value is User {
  return (
    isPlainObject(value) &&
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.name) &&
    isNonEmptyString(value.email) &&
    isUserRole(value.role)
  );
}

export function isUserList(value: unknown): value is UserList {
  return (
    isPlainObject(value) &&
    Array.isArray(value.data) &&
    value.data.every(isUser) &&
    typeof value.total === 'number'
  );
}
