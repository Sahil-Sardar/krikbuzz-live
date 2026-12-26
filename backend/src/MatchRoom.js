import { DurableObject } from 'cloudflare:workers'
import { score, newGame, nextPick, draw, events, BUCKETS, points, rate, overs, currentBowler } from './cricket.js'
import { moderate, answer } from './analysis.js'
import { cachedLines, commentary, phrase } from './commentary.js'

const period = 2750
// About every second delivery with viewers. Reserve writes and AI for fan activity.
const freshInterval = 5400
const poolSize = 3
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
    this.rotation = new Map()
    this.pending = new Map()
    this.retries = new Map()
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS matches(id TEXT PRIMARY KEY NOT NULL, team_a TEXT NOT NULL, team_b TEXT NOT NULL);
      INSERT OR IGNORE INTO matches VALUES ('demo','India','Australia');
      CREATE TABLE IF NOT EXISTS deliveries(seq INTEGER PRIMARY KEY CHECK(seq>0), delivery TEXT NOT NULL, alarm_ms INTEGER);
      CREATE TABLE IF NOT EXISTS balls(match_id TEXT NOT NULL REFERENCES matches(id),
        seq INTEGER NOT NULL CHECK(seq>0), delivery TEXT NOT NULL, PRIMARY KEY(match_id,seq));
      CREATE TABLE IF NOT EXISTS picks(game INTEGER, innings INTEGER, over_no INTEGER, uid TEXT,
        name TEXT, bucket TEXT, points INTEGER, cancelled INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(game,innings,over_no,uid));
      CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, name TEXT, body TEXT, sent INTEGER);
      CREATE TABLE IF NOT EXISTS chat_limits(uid TEXT PRIMARY KEY, attempts TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS phrases(kind TEXT PRIMARY KEY, content TEXT);
    `)
    // Store the last committed timer alongside the delivery, without an extra row or index.
    if (!this.rows('PRAGMA table_info(deliveries)').some((c) => c.name === 'alarm_ms')) {
      this.sql.exec('ALTER TABLE deliveries ADD COLUMN alarm_ms INTEGER')
    }
    // Preserve any data from the original local demo. MatchRoom already scopes storage to one match.
    if (!this.rows('SELECT 1 FROM deliveries LIMIT 1').length) {
      this.sql.exec("INSERT INTO deliveries(seq,delivery) SELECT seq,delivery FROM balls WHERE match_id='demo'")
    }
    // A five-over innings has at most 60 events, because extras never occur consecutively.
    const recent = this.rows('SELECT delivery,alarm_ms FROM deliveries ORDER BY seq DESC LIMIT 120')
    this.lastAlarm = recent[0]?.alarm_ms ?? null
    const saved = recent.map((r) => JSON.parse(r.delivery))
    this.nextFresh = saved.length ? saved[0].at + freshInterval : 0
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
    for (const r of this.rows('SELECT * FROM phrases')) {
      // Older rooms stored one unquoted string per outcome.
      const checked = cachedLines(r.kind, r.content).slice(0, poolSize)
      if (checked.length) this.templates.set(r.kind, checked)
    }
    this.messages = this.rows(
      'SELECT id,name,body AS text,sent AS at FROM messages ORDER BY id DESC LIMIT 40',
    ).reverse()
    this.leaders = this.board()
    this.ctx.blockConcurrencyWhile(() => this.ensureRunning())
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
  #page(since, until, limit) {
    return this.rows(
      'SELECT seq,delivery FROM deliveries WHERE seq>? AND seq<=? ORDER BY seq LIMIT ?',
      since,
      until,
      limit,
    )
  }
  history(since, until, limit) {
    return this.#page(since, until, limit).map((r) => JSON.parse(r.delivery))
  }
  #streamHistory(cursor) {
    // One DO fetch regardless of range. Pull bounded pages of already serialized
    // JSON as the client consumes the response, stopping at the initial sequence.
    const until = this.seq
    const encoder = new TextEncoder()
    let prefix = '{"balls":['
    const stream = new ReadableStream({
      pull: (controller) => {
        const page = cursor < until ? this.#page(cursor, until, 256) : []
        if (cursor < until && !page.length) throw Error('Missing delivery')
        for (const row of page) {
          if (row.seq !== ++cursor) throw Error('Missing delivery')
        }
        const end = cursor >= until
        const data = page.map((r) => r.delivery).join(',')
        controller.enqueue(encoder.encode(prefix + data + (end ? ']}' : '')))
        if (end) controller.close()
        prefix = ','
      },
    })
    return new Response(stream, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        // An active room can still serve the previous version after a Worker rollout.
        ...(this.env.WORKER_VERSION?.id && { 'X-Match-Room-Version': this.env.WORKER_VERSION.id }),
      },
    })
  }
  latest() {
    return this.seq
  }
  async ensureRunning() {
    if ((await this.ctx.storage.getAlarm()) !== null) return
    // A late repair should resume immediately, without generating a burst of backdated balls.
    const now = Date.now()
    const due = Math.min(this.last?.at ?? now, now) + period
    await this.ctx.storage.setAlarm(Math.max(now, due))
  }
  async alarm({ scheduledTime = Date.now() } = {}) {
    // Cloudflare can redeliver the same alarm after a restart or a failed setAlarm.
    if (this.lastAlarm != null && scheduledTime <= this.lastAlarm) return this.ensureRunning()
    const next = Date.now() + period
    try {
      this.deliver(draw(this.last), scheduledTime)
    } catch (error) {
      console.error('Demo delivery failed', error.name)
      // Allow one quick recovery for a transient write failure, then resume normal cadence.
      if (this.lastAlarm !== scheduledTime && !this.recovering) {
        this.recovering = true
        return this.ctx.storage.setAlarm(Date.now() + 150)
      }
    }
    this.recovering = false
    // Let scheduling errors propagate for platform retry. The cron repairs a missing alarm.
    await this.ctx.storage.setAlarm(next)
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
  deliver(kind, alarmTime = this.lastAlarm) {
    // Advance the live cursor only after both the ball and its awards are durable.
    const next = structuredClone(this.match)
    const b = score(next, this.seq + 1, kind, Date.now())
    const lines = this.templates.get(kind) || []
    const variant = this.rotation.get(kind) || 0
    const line = this.env.AI ? lines[variant] : undefined
    b.commentary = commentary(b, line)
    b.source = line ? 'cached' : 'data'
    this.ctx.storage.transactionSync(() => {
      if (b.settled) this.#settleOver(b, next.finished || next.innings !== b.innings)
      this.sql.exec('INSERT INTO deliveries(seq,delivery,alarm_ms) VALUES (?,?,?)',
        b.seq, JSON.stringify(b), alarmTime)
    })
    if (this.match.game !== b.game) {
      this.feed = []
      this.leaders = []
    }
    this.match = next
    this.seq = b.seq
    this.lastAlarm = alarmTime
    this.feed.push(b)
    if (b.settled) this.leaders = this.board()
    this.broadcast({ ...b, state: this.snapshot() })
    // Coalesce cold misses. A warm ball already has a safe line, so only
    // its own fresh generation can change it. Never wait before broadcasting.
    if (line) this.rotation.set(kind, (variant + 1) % lines.length)
    if (this.env.AI && (this.retries.get(kind)?.at || 0) <= b.at) {
      const waiting = this.pending.get(kind)
      const refresh = b.at >= this.nextFresh && (this.peers.size || lines.length < poolSize)
      if (waiting && !line) waiting.push(b)
      else if (!waiting && (!line || refresh)) {
        this.nextFresh = b.at + freshInterval
        this.pending.set(kind, [b])
        this.ctx.waitUntil(this.enrich(kind, lines.length === poolSize ? variant : lines.length))
      }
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
  async enrich(kind, variant) {
    let success = false
    try {
      const line = await phrase(this.env.AI, kind, variant)
      if (!line) return
      const pool = this.templates.get(kind) || []
      const add = pool.length < poolSize && !pool.includes(line)
      const lines = add ? [...pool, line] : pool
      const updates = this.pending.get(kind).map((b, i) => ({
        ...b, commentary: commentary(b, line), source: i ? 'cached' : 'ai',
      }))
      this.ctx.storage.transactionSync(() => {
        if (add) this.sql.exec(
          'INSERT INTO phrases VALUES (?,?) ON CONFLICT(kind) DO UPDATE SET content=excluded.content',
          kind, JSON.stringify(lines),
        )
        for (const b of updates) {
          this.sql.exec('UPDATE deliveries SET delivery=? WHERE seq=?', JSON.stringify(b), b.seq)
        }
      })
      this.templates.set(kind, lines)
      if (add) this.rotation.set(kind, 0)
      success = true
      this.retries.delete(kind)
      for (const b of updates) {
        const saved = this.feed.find((item) => item.seq === b.seq)
        if (saved) Object.assign(saved, b)
        this.broadcast({ type: 'commentary', seq: b.seq, commentary: b.commentary, source: b.source })
      }
    } catch (error) {
      console.error('Could not save commentary', error.name)
    } finally {
      this.pending.delete(kind)
      // Failed refreshes never displace a cached line or rewrite old deliveries.
      if (!success) {
        // Retry only on a future matching ball. Back off during a sustained outage.
        const failures = (this.retries.get(kind)?.failures || 0) + 1
        const delay = failures === 1 ? 15000 : failures === 2 ? 60000 : 600000
        this.retries.set(kind, { failures, at: Date.now() + delay })
      }
    }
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
      answer: await answer(this.env.AI, question, structuredClone(this.match), this.last, this.feed),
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
    const url = new URL(request.url)
    const since = url.searchParams.get('since')
    if (url.pathname.endsWith('/balls')) return this.#streamHistory(Number(since))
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
          const batch = this.#page(cursor, this.seq, 256)
          if (!batch.length) {
            ws.close(1011, 'History unavailable')
            return
          }
          for (const b of batch) {
            if (b.seq !== cursor + 1) throw Error('Missing delivery')
            ws.send(b.delivery)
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
