import { verify } from 'hono/jwt'

export async function requireAuth(c, next) {
  const header = c.req.header('Authorization')

  if (!header || !header.startsWith('Bearer ')) {
    return c.json({
      error: 'Authentication required'
    }, 401)
  }

  const token = header.slice(7)

  if (!c.env.JWT_SECRET) {
    return c.json({
      error: 'Authentication unavailable'
    }, 500)
  }

  let payload

  try {
    payload = await verify(
      token,
      c.env.JWT_SECRET,
      'HS256'
    )
  } catch {
    return c.json({
      error: 'Invalid or expired token'
    }, 401)
  }

  if (
    typeof payload.sub !== 'string' ||
    typeof payload.exp !== 'number'
  ) {
    return c.json({
      error: 'Invalid token'
    }, 401)
  }

  const store = c.env.AUTH_STORE.getByName('users')

  const user = await store.getUserById(payload.sub)

  if (!user) {
    return c.json({
      error: 'User not found'
    }, 401)
  }

  c.set('user', user)

  await next()
}

export async function requireAdmin(c, next) {
  const user = c.get('user')

  if (!user || user.role !== 'admin') {
    return c.json({
      error: 'Admin access required'
    }, 403)
  }

  await next()
}