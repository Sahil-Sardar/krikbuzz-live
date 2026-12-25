import { Hono } from 'hono'
import { sign } from 'hono/jwt'

const auth = new Hono()

async function createToken(user, secret) {
  const now = Math.floor(Date.now() / 1000)

  return sign({
    sub: user.id,
    role: user.role,
    iat: now,
    exp: now + 86400
  }, secret, 'HS256')
}

auth.post('/signup', async (c) => {
  const body = await c.req.json().catch(() => null)

  if (
    typeof body?.name !== 'string' ||
    typeof body?.email !== 'string' ||
    typeof body?.password !== 'string'
  ) {
    return c.json({ error: 'All fields are required' }, 400)
  }

  const name = body.name.trim()
  const email = body.email.trim().toLowerCase()
  const password = body.password

  if (!name || name.length > 80) {
    return c.json({ error: 'Invalid name' }, 400)
  }

  if (
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    return c.json({ error: 'Invalid email' }, 400)
  }

  if (password.length < 8 || password.length > 128) {
    return c.json({
      error: 'Password must contain 8 to 128 characters'
    }, 400)
  }

  if (!c.env.JWT_SECRET) {
    return c.json({ error: 'Authentication unavailable' }, 500)
  }

  const store = c.env.AUTH_STORE.getByName('users')

  const user = await store.signup(name, email, password)

  if (!user) {
    return c.json({ error: 'Email already registered' }, 409)
  }

  const token = await createToken(user, c.env.JWT_SECRET)

  return c.json({ token, user }, 201)
})

auth.post('/login', async (c) => {
  const body = await c.req.json().catch(() => null)

  if (
    typeof body?.email !== 'string' ||
    typeof body?.password !== 'string' ||
    body.email.length > 254 ||
    body.password.length > 128
  ) {
    return c.json({ error: 'Invalid credentials' }, 400)
  }

  const email = body.email.trim().toLowerCase()
  const password = body.password

  if (!c.env.JWT_SECRET) {
    return c.json({ error: 'Authentication unavailable' }, 500)
  }

  const store = c.env.AUTH_STORE.getByName('users')

  const user = await store.login(email, password)

  if (!user) {
    return c.json({
      error: 'Invalid email or password'
    }, 401)
  }

  const token = await createToken(user, c.env.JWT_SECRET)

  return c.json({ token, user })
})

export default auth