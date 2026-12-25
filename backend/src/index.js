import { Hono } from 'hono'
import auth from './auth.js'

export { MatchRoom } from './MatchRoom.js'
export { AuthStore } from './AuthStore.js'

const app = new Hono()

// Health check
app.get('/api/health', (c) => {
  return c.json({
    status: 'ok'
  })
})

// Authentication routes
app.route('/api/auth', auth)

// Get all matches
app.get('/api/matches', async (c) => {
  const room = c.env.MATCH_ROOM.getByName('demo')

  const matches = await room.getMatches()

  return c.json({ matches })
})

export default app