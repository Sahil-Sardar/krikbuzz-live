import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import auth from './auth.js'
import { requireAuth, requireAdmin } from './middleware/authMiddleware.js'
export { MatchRoom } from './MatchRoom.js'
export { AuthStore } from './AuthStore.js'

const app = new Hono()
const room = (c) => c.env.MATCH_ROOM.getByName('demo')
const json = async (c) => {
  const data = await c.req.json().catch(() => null)
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
}
const result = (c, x) => (x?.error ? c.json({ error: x.error }, x.status) : c.json(x))
const cursor = (c) => {
  const raw = c.req.query('since') ?? '0'
  return /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : -1
}
app.use(
  '/api/*',
  bodyLimit({ maxSize: 8192, onError: (c) => c.json({ error: 'Request too large' }, 413) }),
)
app.use('/api/*', async (c, next) => {
  c.header('Cache-Control', 'no-store')
  if (
    c.req.method === 'POST' &&
    (/^\/api\/auth\//.test(c.req.path) || c.req.path.endsWith('/ask'))
  ) {
    const key =
      (c.req.header('CF-Connecting-IP') || 'local') +
      ':' +
      (c.req.path.endsWith('/ask') ? 'ask' : 'auth')
    if (!(await c.env.REQUEST_LIMIT.limit({ key })).success)
      return c.json({ error: 'Too many requests. Try again in a minute.' }, 429)
  }
  await next()
})
app.get('/api/health', (c) => c.json({ status: 'ok' }))
app.route('/api/auth', auth)
app.get('/api/auth/me', requireAuth, (c) => c.json({ user: c.get('user') }))
app.get('/api/admin/check', requireAuth, requireAdmin, (c) =>
  c.json({ message: 'Admin access granted' }),
)
app.get('/api/matches', async (c) => c.json({ matches: await room(c).getMatches() }))
app.use('/api/matches/:id/*', async (c, next) => {
  if (c.req.param('id') !== 'demo') return c.json({ error: 'Unknown match' }, 404)
  await next()
})
app.get('/api/matches/:id/balls', async (c) => {
  let at = cursor(c)
  if (at < 0) return c.json({ error: 'Invalid cursor' }, 400)
  const match = room(c)
  const until = await match.latest()
  // Bound each RPC while streaming the complete requested interval as one JSON object.
  let first = true
  const stream = new ReadableStream({
    async pull(controller) {
      const page = await match.history(at, until, 256)
      if (!page.length && at < until) throw Error('Missing delivery')
      if (page.length) at = page.at(-1).seq
      const end = at >= until
      const data = JSON.stringify(page).slice(1, -1)
      controller.enqueue(
        new TextEncoder().encode((first ? '{"balls":[' : ',') + data + (end ? ']}' : '')),
      )
      first = false
      if (end) controller.close()
    },
  })
  return new Response(stream, {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
})
app.get('/ws', (c) => {
  if (c.req.query('matchId') !== 'demo' || cursor(c) < 0)
    return c.json({ error: 'Invalid match or cursor' }, 400)
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') return c.text('Upgrade required', 426)
  return room(c).fetch(c.req.raw)
})
const base = '/api/matches/:id'
app.post(base + '/simulate', requireAuth, requireAdmin, async (c) => {
  const body = await json(c)
  return result(c, await room(c).manual(body.kind == null ? '' : String(body.kind)))
})
app.post(base + '/predictions', requireAuth, async (c) =>
  result(c, await room(c).predict(c.get('user'), await json(c))),
)
app.get(base + '/predictions', requireAuth, async (c) =>
  c.json({ picks: await room(c).myPicks(c.get('user').id, c.req.query('previous') === '1') }),
)
app.get(base + '/leaderboard', async (c) => c.json({ leaderboard: await room(c).boardNow() }))
for (const [path, field, limit] of [
  ['chat', 'text', 240],
  ['ask', 'question', 240],
]) {
  const handler = async (c) => {
    const raw = (await json(c))[field]
    if (typeof raw !== 'string' || !raw.trim() || raw.length > limit)
      return c.json({ error: 'Enter 1–240 characters.' }, 400)
    return result(
      c,
      path === 'ask'
        ? await room(c).ask(raw.trim())
        : await room(c).chat(c.get('user'), raw.trim()),
    )
  }
  if (path === 'chat') app.post(base + '/' + path, requireAuth, handler)
  else app.post(base + '/' + path, handler)
}
app.notFound((c) => c.json({ error: 'Not found' }, 404))
export default {
  fetch: app.fetch,
  async scheduled(_event, env) {
    // Repair an interrupted timer even if no visitors are on the site.
    await env.MATCH_ROOM.getByName('demo').ensureRunning()
  },
}
