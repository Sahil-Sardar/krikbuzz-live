import test from 'node:test'
import assert from 'node:assert/strict'

import {
  hashPassword,
  verifyPassword
} from '../src/utils/password.js'

test('accepts the correct password and rejects a wrong one', () => {
  const saved = hashPassword('demo-only-123')

  assert.equal(verifyPassword('demo-only-123', saved), true)
  assert.equal(verifyPassword('wrong', saved), false)
})

test('the same password gets a different salt each time', () => {
  assert.notEqual(
    hashPassword('demo-only-123'),
    hashPassword('demo-only-123')
  )
})