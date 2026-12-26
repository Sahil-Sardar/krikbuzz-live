import { DurableObject } from 'cloudflare:workers'
import { score, newGame, nextPick, draw, events, BUCKETS, points, rate, overs, currentBowler } from './cricket.js'
import { basicLine, phrase, moderate, answer } from './analysis.js'

const period = 2750
const reject = (status, error) => ({ status, error })
function resultFor(points, cancelled = false) {
  if (cancelled) return { status: 'cancelled', points: 0 }
  if (points == null) return { status: 'pending', points: null }
  return { status: points === 10 ? 'correct' : points === 3 ? 'adjacent' : 'incorrect', points }
}
export class MatchRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.peers = new Set()
    this.templates = new Map()
    this.pending = new Map()
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS matches(id TEXT PRIMARY KEY NOT NULL, team_a TEXT NOT NULL, team_b TEXT NOT NULL);
      INSERT OR IGNORE INTO matches VALUES ('demo','India','Australia');
      CREATE TABLE IF NOT EXISTS deliveries(seq INTEGER PRIMARY KEY CHECK(seq>0), delivery TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS balls(match_id TEXT NOT NULL REFERENCES matches(id),
        seq INTEGER NOT NULL CHECK(seq>0), delivery TEXT NOT NULL, PRIMARY KEY(match_id,seq));
      CREATE TABLE IF NOT EXISTS picks(game INTEGER, innings INTEGER, over_no INTEGER, uid TEXT,
        name TEXT, bucket TEXT, points INTEGER, cancelled INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(game,innings,over_no,uid));
      CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, name TEXT, body TEXT, sent INTEGER);
      CREATE TABLE IF NOT EXISTS chat_limits(uid TEXT PRIMARY KEY, attempts TEXT NOT NULL);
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
    // Older rooms left unstarted overs pending when an innings ended early.
    if (!this.rows('PRAGMA table_info(picks)').some((column) => column.name === 'cancelled')) {
      ctx.storage.transactionSync(() => {
        this.sql.exec('ALTER TABLE picks ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0')
        this.sql.exec(
          `UPDATE picks SET cancelled=1, points=0 WHERE points IS NULL AND
           (game < ? OR (game=? AND innings < ?))`,
          this.match.game, this.match.game, this.match.finished ? 3 : this.match.innings,
        )
      })
    }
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
      FROM picks WHERE game=? AND points IS NOT NULL AND cancelled=0 GROUP BY uid,name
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
    // Advance the live cursor only after both the ball and its awards are durable.
    const next = structuredClone(this.match)
    const b = score(next, this.seq + 1, kind, Date.now())
    const line = this.env.AI && this.templates.get(kind)
    b.commentary = line ? b.batter + ' · ' + line : basicLine(b)
    b.source = line ? 'cached' : 'data'
    this.ctx.storage.transactionSync(() => {
      if (b.settled) this.#settleOver(b, next.finished || next.innings !== b.innings)
      this.sql.exec('INSERT INTO deliveries VALUES (?,?)', b.seq, JSON.stringify(b))
    })
    if (this.match.game !== b.game) {
      this.feed = []
      this.leaders = []
    }
    this.match = next
    this.seq = b.seq
    this.feed.push(b)
    if (b.settled) this.leaders = this.board()
    this.broadcast({ ...b, state: this.snapshot() })
    // While fans are connected, generate a line for every delivery in the background.
    // With no audience, reuse approved AI phrases for identical outcomes to save quota.
    if (this.env.AI && (this.peers.size || (!line && (this.pending.get(kind) || 0) < Date.now()))) {
      this.pending.set(kind, Date.now() + 120000)
      this.ctx.waitUntil(this.enrich(b))
    }
    return b
  }
  #settleOver(b, inningsEnded) {
    // A started over scores its actual total, even if a chase or all-out ends it early.
    // Publish only the three possible results, never the fans' individual picks.
    b.awards = {}
    for (const bucket of BUCKETS) {
      const award = resultFor(points(bucket, b.overRuns))
      b.awards[bucket] = award
      this.sql.exec(
        `UPDATE picks SET points=? WHERE game=? AND innings=? AND over_no=?
         AND bucket=? AND points IS NULL`,
        award.points, b.game, b.innings, b.over, bucket,
      )
    }
    if (inningsEnded) {
      b.cancelledLaterOvers = true
      this.sql.exec(
        `UPDATE picks SET cancelled=1, points=0 WHERE game=? AND innings=?
         AND over_no>? AND points IS NULL`,
        b.game, b.innings, b.over,
      )
    }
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
    return { ...target, bucket: body.bucket, ...resultFor(null) }
  }
  myPicks(uid, previous = false) {
    return this.rows(
      `SELECT game,innings,over_no AS overNumber,bucket,points,cancelled FROM picks
       WHERE game>=? AND uid=? ORDER BY game,innings,over_no`,
      this.match.game - (previous ? 1 : 0),
      uid,
    ).map(({ cancelled, ...pick }) => ({ ...pick, ...resultFor(pick.points, cancelled) }))
  }
  #reserveChat(uid, now) {
    // The room is the sole writer. No await between reading and reserving a slot.
    const [row] = this.rows('SELECT attempts FROM chat_limits WHERE uid=?', uid)
    const times = row ? JSON.parse(row.attempts).filter((at) => at > now - 10000) : []
    if (times.length >= 5) return false
    times.push(now)
    this.sql.exec(
      `INSERT INTO chat_limits(uid,attempts) VALUES (?,?)
       ON CONFLICT(uid) DO UPDATE SET attempts=excluded.attempts`,
      uid, JSON.stringify(times),
    )
    return true
  }
  async chat(user, raw) {
    if (!user?.id) return reject(401, 'Authentication required')
    if (typeof raw !== 'string' || raw.length > 240 || !raw.isWellFormed() ||
        /[\p{Cc}\p{Bidi_Control}]/u.test(raw) || !/[^\s\p{Cf}\p{M}]/u.test(raw)) {
      return reject(400, 'Enter 1–240 visible characters.')
    }
    const text = raw.trim()
    if (!this.#reserveChat(user.id, Date.now()))
      return reject(429, 'Maximum 5 messages in 10 seconds.')
    const verdict = await moderate(this.env.AI, text)
    if (verdict === 'unavailable')
      return reject(422, 'Chat moderation is temporarily unavailable. Try again later.')
    if (verdict !== 'safe')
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
