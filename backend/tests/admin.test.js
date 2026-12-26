import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { AuthStore, fixture, worker } from './room-fixture.js'

test('admin routes read the current configured user ID even when the JWT role is stale', async (t) => {
  const { room } = fixture(t)
  const { storage } = fixture(t)
  const env = {
    JWT_SECRET: randomBytes(64).toString('base64url'),
    REQUEST_LIMIT: { limit: async () => ({ success: true }) },
    MATCH_ROOM: { getByName: () => room },
  }
  const auth = new AuthStore({ storage }, env)
  env.AUTH_STORE = { getByName: () => auth }
  async function call(path, status, token, body) {
    const response = await worker.fetch(new Request('https://example.invalid/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(token && { Authorization: 'Bearer ' + token }),
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    }), env)
    assert.equal(response.status, status, path)
    return response.json()
  }
  const user = (name) => ({ name, email: randomUUID() + '@example.invalid', password: randomUUID(), role: 'admin' })
  const first = await call('auth/signup', 201, null, user('First'))
  const credentials = user('Second')
  const second = await call('auth/signup', 201, null, credentials)
  assert.equal(first.user.role, 'fan')
  assert.equal(second.user.role, 'fan')
  const simulate = 'matches/demo/simulate'
  await call('admin/check', 401)
  await call(simulate, 401, null, { kind: '6' })
  await call('admin/check', 403, second.token)
  env.ADMIN_USER_ID = second.user.id
  await call('admin/check', 403, first.token)
  await call(simulate, 403, first.token, { kind: '4', role: 'admin', id: second.user.id })
  assert.equal(room.latest(), 0)
  await call('admin/check', 200, second.token)
  const admin = await call('auth/login', 200, null, credentials)
  assert.equal(admin.user.role, 'admin')
  assert.equal((await call(simulate, 200, admin.token, { kind: '6' })).kind, '6')
  delete env.ADMIN_USER_ID
  await call('admin/check', 403, admin.token)
  await call(simulate, 403, admin.token, { kind: '4' })
  assert.equal(room.latest(), 1)
})
