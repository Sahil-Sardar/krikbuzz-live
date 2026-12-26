import { DurableObject } from 'cloudflare:workers'
import { score, newGame, nextPick, draw, events, BUCKETS, points, rate, overs, currentBowler } from './cricket.js'
import { basicLine, phrase, approved, answer } from './analysis.js'

const period = 2750
const reject = (status, error) => ({ status, error })
export class MatchRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.peers = new Set()
    this.recent = new Map()
    this.templates = new Map()
    this.pending = new Map()
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS matches(id TEXT PRIMARY KEY NOT NULL, team_a TEXT NOT NULL, team_b TEXT NOT NULL);
      INSERT OR IGNORE INTO matches VALUES ('demo','India','Australia');
      CREATE TABLE IF NOT EXISTS deliveries(seq INTEGER PRIMARY KEY CHECK(seq>0), delivery TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS balls(match_id TEXT NOT NULL REFERENCES matches(id),
        seq INTEGER NOT NULL CHECK(seq>0), delivery TEXT NOT NULL, PRIMARY KEY(match_id,seq));
      CREATE TABLE IF NOT EXISTS picks(game INTEGER, innings INTEGER, over_no INTEGER, uid TEXT,
        name TEXT, bucket TEXT, points INTEGER, PRIMARY KEY(game,innings,over_no,uid));
      CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, name TEXT, body TEXT, sent INTEGER);
      CREATE TABLE IF NOT EXISTS phrases(kind TEXT PRIMARY KEY, content TEXT);
    `)
    // Preserve any data from the original local demo. MatchRoom already scopes storage to one match.
    if (!this.rows('SELECT 1 FROM deliveries LIMIT 1').length) {
      this.sql.exec("INSERT INTO deliveries SELECT seq,delivery FROM balls WHERE match_id='demo'")
    }
    // A five-over innings has at most 60 events, because extras never occur consecutively.
    const saved = this.rows('SELECT delivery FROM deliveries ORDER BY seq DESC LIMIT 120').map(
      (r) => JSON.parse(r.delivery),
    )
    this.seq = saved[0]?.seq || 0
    this.match = newGame(saved[0]?.game || 1)
    this.feed = saved.filter((b) => b.game === this.match.game).reverse()
    for (const b of this.feed) score(this.match, b.seq, b.kind, b.at)
    for (const r of this.rows('SELECT * FROM phrases')) this.templates.set(r.kind, r.content)
    this.messages = this.rows(
      'SELECT id,name,body AS text,sent AS at FROM messages ORDER BY id DESC LIMIT 40',
    ).reverse()
    this.leaders = this.board()
    this.ctx.blockConcurrencyWhile(async () => {
      if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(Date.now() + period)
    })
  }
  rows(statement, ...args) {
    return this.sql.exec(statement, ...args).toArray()
  }
  get last() {
    return this.feed.at(-1)
  }
  board() {
    return this.rows(
      `SELECT uid AS id, name, SUM(points) AS points, COUNT(points) AS played
      FROM picks WHERE game=? AND points IS NOT NULL GROUP BY uid,name
      ORDER BY points DESC,played DESC,uid LIMIT 50`,
      this.match.game,
    )
  }
  snapshot() {
    return {
      id: 'demo',
      team_a: 'India',
      team_b: 'Australia',
      seq: this.seq,
      ...this.match,
      currentBowler: currentBowler(this.match),
      sides: this.match.sides.map((s) => ({ ...s, overs: overs(s.legal), runRate: rate(s) })),
      next: nextPick(this.match, this.last),
      leaders: this.leaders,
      ai: !!this.env.AI,
    }
  }
  getMatches() {
    return [this.snapshot()]
  }
  boardNow() {
    return this.leaders
  }
  history(since, until, limit) {
    return this.rows(
      'SELECT delivery FROM deliveries WHERE seq>? AND seq<=? ORDER BY seq LIMIT ?',
      since,
      until,
      limit,
    ).map((r) => JSON.parse(r.delivery))
  }
  latest() {
    return this.seq
  }
  async ensureRunning() {
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + period)
  }
  alarm() {
    this.ctx.storage.setAlarm(Date.now() + period)
    this.deliver(draw(this.last))
  }
  manual(kind) {
    if (
      kind &&
      (!events.includes(kind) || (['Wd', 'Nb'].includes(kind) && this.last && !this.last.legal))
    ) {
      return reject(400, 'Use 0, 1, 2, 3, 4, 6, W, Wd or Nb. Consecutive extras are disabled.')
    }
    return this.deliver(kind || draw(this.last))
  }
  deliver(kind) {
    const previousGame = this.match.game
    const b = score(this.match, ++this.seq, kind, Date.now())
    if (previousGame !== b.game) {
      this.feed = []
      this.leaders = []
    }
    const line = this.env.AI && this.templates.get(kind)
    b.commentary = line ? b.batter + ' · ' + line : basicLine(b)
    b.source = line ? 'cached' : 'data'
    this.sql.exec('INSERT INTO deliveries VALUES (?,?)', b.seq, JSON.stringify(b))
    this.feed.push(b)
    if (b.settled) {
      const args = [b.game, b.innings, b.over]
      const winners = this.rows(
        'SELECT * FROM picks WHERE game=? AND innings=? AND over_no=?',
        ...args,
      )
      for (const pick of winners) {
        this.sql.exec(
          'UPDATE picks SET points=? WHERE game=? AND innings=? AND over_no=? AND uid=?',
          points(pick.bucket, b.overRuns),
          ...args,
          pick.uid,
        )
      }
      this.leaders = this.board()
    }
    this.broadcast({ ...b, state: this.snapshot() })
    // While fans are connected, generate a line for every delivery in the background.
    // With no audience, reuse approved AI phrases for identical outcomes to save quota.
    if (this.env.AI && (this.peers.size || (!line && (this.pending.get(kind) || 0) < Date.now()))) {
      this.pending.set(kind, Date.now() + 120000)
      this.ctx.waitUntil(this.enrich(b))
    }
    return b
  }
  async enrich(b) {
    const line = await phrase(this.env.AI, b.kind)
    if (!line) return
    if (!this.templates.has(b.kind)) {
      this.templates.set(b.kind, line)
      this.sql.exec('INSERT OR REPLACE INTO phrases VALUES (?,?)', b.kind, line)
    }
    b.commentary = b.batter + ' · ' + line
    b.source = 'ai'
    this.sql.exec('UPDATE deliveries SET delivery=? WHERE seq=?', JSON.stringify(b), b.seq)
    this.broadcast({ type: 'commentary', seq: b.seq, commentary: b.commentary })
  }
  predict(user, body) {
    const target = nextPick(this.match, this.last)
    if (!BUCKETS.includes(body.bucket)) return reject(400, 'Invalid bucket')
    if (
      body.innings !== target.innings ||
      body.over !== target.over ||
      (body.game != null && body.game !== target.game)
    )
      return reject(409, 'That prediction window is closed.')
    const rows = this.rows(
      `INSERT INTO picks(game,innings,over_no,uid,name,bucket)
      VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING bucket`,
      target.game,
      target.innings,
      target.over,
      user.id,
      user.name,
      body.bucket,
    )
    if (!rows.length) return reject(409, 'Your prediction is already locked.')
    return { ...target, bucket: body.bucket }
  }
  myPicks(uid) {
    return this.rows(
      'SELECT game,innings,over_no AS overNumber,bucket,points FROM picks WHERE game>=? AND uid=? ORDER BY game,innings,over_no',
      this.match.game,
      uid,
    )
  }
  async chat(user, text) {
    const now = Date.now()
    for (const [key, times] of this.recent) if (times.at(-1) <= now - 10000) this.recent.delete(key)
    const times = (this.recent.get(user.id) || []).filter((t) => t > now - 10000)
    if (times.length >= 5) return reject(429, 'Maximum 5 messages in 10 seconds.')
    this.recent.set(user.id, [...times, now])
    if (!(await approved(this.env.AI, text)))
      return reject(422, 'Message blocked by moderation. Try another message.')
    const [msg] = this.rows(
      'INSERT INTO messages(name,body,sent) VALUES (?,?,?) RETURNING id,name,body AS text,sent AS at',
      user.name,
      text,
      Date.now(),
    )
    this.messages = [...this.messages.slice(-39), msg]
    this.broadcast({ type: 'chat', message: msg })
    return msg
  }
  async ask(question) {
    const seq = this.seq
    return {
      answer: await answer(this.env.AI, question, structuredClone(this.match), this.last),
      seq,
    }
  }
  broadcast(packet) {
    const text = JSON.stringify(packet)
    for (const ws of this.peers) {
      try {
        ws.send(text)
      } catch {
        this.peers.delete(ws)
      }
    }
  }
  async fetch(request) {
    const since = new URL(request.url).searchParams.get('since')
    if (since !== null && Number(since) > this.seq)
      return new Response('Unknown cursor', { status: 409 })
    const [client, ws] = Object.values(new WebSocketPair())
    ws.accept()
    let closed = false
    const forget = () => {
      closed = true
      this.peers.delete(ws)
    }
    ws.addEventListener('close', forget)
    ws.addEventListener('error', forget)
    let cursor = since === null ? this.seq : Number(since)
    // Join the live set only after catching the moving high-water mark.
    // No await between the final cursor check and joining.
    const drain = () => {
      if (closed) return
      try {
        if (cursor < this.seq) {
          const batch = this.history(cursor, this.seq, 256)
          if (!batch.length) {
            ws.close(1011, 'History unavailable')
            return
          }
          for (const b of batch) {
            ws.send(JSON.stringify(b))
            cursor = b.seq
          }
          if (cursor < this.seq) {
            setTimeout(drain, 10)
            return
          }
        }
        ws.send(
          JSON.stringify({
            type: 'snapshot',
            state: this.snapshot(),
            feed: this.feed,
            messages: this.messages,
          }),
        )
        this.peers.add(ws)
      } catch {
        forget()
        try {
          ws.close(1011, 'Reconnect')
        } catch {}
      }
    }
    drain()
    return new Response(null, { status: 101, webSocket: client })
  }
}
