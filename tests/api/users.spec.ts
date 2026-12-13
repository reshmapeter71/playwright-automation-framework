/**
 * Sample API suite: CRUD on `/users` with token auth, contract validation and auto-cleanup.
 *
 * Pattern to copy:
 *  1. `test.use({ authCredentials, authTokenEndpoint })` to get a Bearer token automatically.
 *     (Alternative: `test.use({ authProviderOption: new StaticTokenAuthProvider({ token }) })`.)
 *  2. Call `api.get/post/put/patch/delete` with a `validator` to enforce the response contract.
 *     Any non-2xx status throws a classified `FeatureBugError` unless you pass `expectedStatus`.
 *  3. Register teardown with `cleanup.registerCleanup(...)` right after creating data, so the
 *     data is removed even if the test fails halfway.
 */
import { expect, test } from '@fixtures/test';
import { getAccounts, getUsersData, uniqueEmail } from '../data/testData';
import { isUser, isUserList, type NewUserPayload, type User } from '../data/schemas';

const { validUser } = getAccounts();
const { newUsers } = getUsersData();

test.use({
  authCredentials: { username: validUser.username, password: validUser.password },
  authTokenEndpoint: '/auth/token',
});

test.describe('Users API', { tag: '@api' }, () => {
  test('health check is reachable without auth', async ({ api }) => {
    const response = await api.get<{ status: string }>('/health', { skipAuth: true });

    expect(response.status).toBe(200);
    expect(response.data.status).toBe('ok');
  });

  test('lists users matching the contract', async ({ api }) => {
    const response = await api.get('/users', { validator: isUserList });

    expect(response.data.total).toBe(response.data.data.length);
    expect(response.durationMs).toBeLessThan(2_000);
  });

  test('filters users by role', async ({ api }) => {
    const response = await api.get('/users', {
      params: { role: 'admin' },
      validator: isUserList,
    });

    expect(response.data.data.every((user) => user.role === 'admin')).toBe(true);
  });

  test('creates, reads, updates and deletes a user', async ({ api, cleanup }) => {
    const template = newUsers[0] as NewUserPayload;
    const payload: NewUserPayload = { ...template, email: uniqueEmail(template.email) };

    const created = await test.step('Create user', async () => {
      const response = await api.post('/users', {
        data: payload,
        expectedStatus: 201,
        validator: isUser,
      });
      // Registered immediately: runs during teardown even if a later assertion fails.
      // 404 is accepted because the test itself deletes the user on the happy path.
      cleanup.registerCleanup(async () => {
        await api.delete(`/users/${response.data.id}`, { expectedStatus: [204, 404] });
      }, `delete user ${response.data.id}`);
      return response.data;
    });

    expect(created).toMatchObject({ ...payload });

    await test.step('Read user', async () => {
      const response = await api.get(`/users/${created.id}`, { validator: isUser });
      expect(response.data).toEqual(created);
    });

    await test.step('Update role', async () => {
      const response = await api.patch<User>(`/users/${created.id}`, {
        data: { role: 'admin' },
        validator: isUser,
      });
      expect(response.data.role).toBe('admin');
    });

    await test.step('Delete user', async () => {
      await api.delete(`/users/${created.id}`, { expectedStatus: 204 });
      await api.get(`/users/${created.id}`, { expectedStatus: 404 });
    });
  });

  test('rejects an invalid payload with 400 and details', async ({ api }) => {
    const response = await api.post<{ error: string; details: string[] }>('/users', {
      data: { name: '', email: 'not-an-email', role: 'superuser' },
      expectedStatus: 400,
    });

    expect(response.data.error).toBe('validation_failed');
    expect(response.data.details).toHaveLength(3);
  });

  test('returns 404 for an unknown user', async ({ api }) => {
    const response = await api.get<{ error: string }>('/users/does-not-exist', {
      expectedStatus: 404,
    });

    expect(response.data.error).toBe('not_found');
  });

  test('rejects requests without a token', async ({ api }) => {
    await api.get('/users', { skipAuth: true, expectedStatus: 401 });
  });
});
