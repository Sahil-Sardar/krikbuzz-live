import { Hono } from 'hono'

export { MatchRoom } from './MatchRoom.js'

const app = new Hono()

// Health check API
app.get('/api/health', (c) => {
  return c.json({
    status: 'ok'
  })
})

// Get all matches
app.get('/api/matches', async (c) => {
  const room = c.env.MATCH_ROOM.getByName('demo')

  const matches = await room.getMatches()

  return c.json({ matches })
})

export default app