import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { Buffer } from 'node:buffer'

const options = {
  N: 16384,
  r: 8,
  p: 5
}

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex')

  const hash = scryptSync(password, salt, 32, options)

  return `scrypt-v1:${salt}:${hash.toString('hex')}`
}

export function verifyPassword(password, stored) {
  if (!/^scrypt-v1:[a-f0-9]{32}:[a-f0-9]{64}$/.test(stored)) {
    return false
  }

  const [, salt, hash] = stored.split(':')

  const candidate = scryptSync(password, salt, 32, options)

  return timingSafeEqual(candidate, Buffer.from(hash, 'hex'))
}