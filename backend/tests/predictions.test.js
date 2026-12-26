import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { DatabaseSync } from 'node:sqlite'

// Run the real MatchRoom against a fresh SQLite database for each test.
// Only the Workers base class, alarm and synchronous storage interface are simulated.
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name !== 'cloudflare:workers') return next(name, context)
    return {
      url: 'data:text/javascript,export class DurableObject { constructor(ctx,env){this.ctx=ctx; this.env=env} }',
      shortCircuit: true,
    }
  },
})
const { MatchRoom } = await import('../src/MatchRoom.js')
hooks.deregister()

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const storage = {
    sql: {
      exec(sql, ...args) {
        if (sql.includes('CREATE TABLE')) return db.exec(sql)
        const rows = db.prepare(sql).all(...args)
        return { toArray: () => rows.map((row) => ({ ...row })) }
      },
    },
    getAlarm: async () => 1,
    transactionSync(fn) {
      db.exec('BEGIN')
      try {
        fn()
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
  }
  const restart = () => new MatchRoom({ storage, blockConcurrencyWhile: (fn) => fn() }, {})
  return { db, restart, room: restart() }
}

const ann = { id: 'a', name: 'Ann' }
const bob = { id: 'b', name: 'Bob' }
const cy = { id: 'c', name: 'Cy' }
function predict(room, user, bucket) {
  const response = room.predict(user, { ...room.snapshot().next, bucket })
  assert.equal(response.status, 'pending')
  assert.equal(response.points, null)
}
function bowl(room, kind, n = 1) {
  let last
  for (let i = 0; i < n; i++) {
    last = room.manual(kind)
    assert.equal(last.type, 'ball')
  }
  return last
}

test('only the open over accepts picks, once per user, even across a restart', (t) => {
  const { room, restart } = fixture(t)
  const body = { ...room.snapshot().next, bucket: '0-5' }
  assert.equal(room.predict(ann, { ...body, bucket: '5-10' }).status, 400)
  for (const change of [{ over: 2 }, { innings: 2 }, { game: 2 }, { over: '1' }]) {
    assert.equal(room.predict(ann, { ...body, ...change }).status, 409)
  }
  room.predict(ann, { ...body, uid: bob.id, points: 10, status: 'correct' })
  assert.equal(room.myPicks(ann.id)[0].points, null)
  assert.deepEqual(room.myPicks(bob.id), [])
  assert.equal(room.predict(ann, { ...body, bucket: '11+' }).status, 409)
  const restored = restart()
  assert.equal(restored.predict(ann, body).status, 409)
  predict(restored, bob, '11+')
  assert.deepEqual(restored.boardNow(), [])
})

for (const first of ['0', 'Wd', 'Nb']) {
  test(first + ' locks the over for every fan on its first delivery', (t) => {
    const { room } = fixture(t)
    const window = room.snapshot().next
    bowl(room, first)
    assert.equal(room.predict(bob, { ...window, bucket: '6-10' }).status, 409)
    assert.equal(room.snapshot().next.over, 2)
    predict(room, ann, '0-5')
  })
}

test('the settling ball publishes the same points as each personal result and the ranked board', (t) => {
  const { room, restart } = fixture(t)
  const packets = []
  room.peers.add({ send: (text) => packets.push(JSON.parse(text)) })
  predict(room, ann, '11+')
  predict(room, bob, '6-10')
  predict(room, cy, '0-5')
  for (const kind of ['6', '4', 'Wd', '0', '0', '0']) bowl(room, kind)
  predict(room, ann, '6-10')
  assert.deepEqual(room.boardNow(), [])
  const end = bowl(room, '0')
  assert.equal(end.overRuns, 11)
  assert.equal(room.snapshot().next.over, 2)
  const packet = packets.at(-1)
  for (const [user, status, points] of [[ann, 'correct', 10], [bob, 'adjacent', 3], [cy, 'incorrect', 0]]) {
    const pick = room.myPicks(user.id)[0]
    assert.equal(pick.status, status)
    assert.equal(pick.points, points)
    assert.deepEqual(packet.awards[pick.bucket], { status, points })
  }
  assert.deepEqual(packet.state.leaders, [
    { ...ann, points: 10, played: 1 },
    { ...bob, points: 3, played: 1 },
    { ...cy, points: 0, played: 1 },
  ])
  assert.equal(room.myPicks(ann.id)[1].status, 'pending')
  const restored = restart()
  assert.deepEqual(restored.myPicks(ann.id), room.myPicks(ann.id))
  assert.deepEqual(restored.history(end.seq - 1, end.seq, 1)[0].awards, packet.awards)
  assert.deepEqual(restored.snapshot().leaders, packet.state.leaders)
  bowl(restored, '1', 6)
  assert.deepEqual(restored.boardNow()[0], { ...ann, points: 20, played: 2 })
  assert.deepEqual(restart().boardNow(), restored.boardNow())
})

test('an all-out scores the partial over and cancels later overs without counting them as played', (t) => {
  const { room, restart } = fixture(t)
  bowl(room, 'W')
  predict(room, ann, '0-5') // over two
  bowl(room, 'W', 6)
  predict(room, ann, '6-10') // over three
  predict(room, bob, '11+')
  bowl(room, '6')
  const end = bowl(room, 'W', 3)
  assert.equal(end.over, 2)
  assert.equal(end.ball, 5)
  assert.equal(end.cancelledLaterOvers, true)
  assert.deepEqual(room.myPicks(ann.id).map((p) => [p.status, p.points]), [
    ['adjacent', 3], ['cancelled', 0],
  ])
  assert.equal(room.myPicks(bob.id)[0].status, 'cancelled')
  assert.deepEqual(room.boardNow(), [{ ...ann, played: 1, points: 3 }])
  const restored = restart()
  assert.deepEqual(restored.myPicks(ann.id), room.myPicks(ann.id))
  predict(restored, ann, '0-5') // first over of innings two
  assert.equal(restored.myPicks(ann.id).at(-1).status, 'pending')
})

test('a chase won on an extra scores that over, cancels the next and resets only the new board', (t) => {
  const { room, restart } = fixture(t)
  bowl(room, '0', 25)
  predict(room, ann, '0-5') // first over of the chase
  bowl(room, '0', 6)
  predict(room, ann, '11+')
  const end = bowl(room, 'Nb')
  assert.ok(room.snapshot().finished)
  assert.equal(end.overRuns, 1)
  assert.deepEqual(room.myPicks(ann.id).map((p) => p.status), ['correct', 'cancelled'])
  assert.deepEqual(room.boardNow(), [{ ...ann, played: 1, points: 10 }])
  predict(room, ann, '6-10') // next game
  const restored = restart()
  bowl(restored, '1')
  assert.deepEqual(restored.boardNow(), [])
  assert.deepEqual(restored.myPicks(ann.id).map((p) => p.status), ['pending'])
  assert.deepEqual(restored.myPicks(ann.id, true).map((p) => p.status), [
    'correct', 'cancelled', 'pending',
  ])
  bowl(restored, '1', 5)
  assert.deepEqual(restored.boardNow(), [{ ...ann, played: 1, points: 10 }])
})

test('an aborted delivery rolls back awards and the live cursor before retry', (t) => {
  const { room, db } = fixture(t)
  predict(room, ann, '0-5')
  bowl(room, '0', 5)
  db.exec("CREATE TRIGGER fail_ball BEFORE INSERT ON deliveries BEGIN SELECT RAISE(ABORT,'failed'); END")
  assert.throws(() => room.manual('0'), /failed/)
  assert.equal(room.latest(), 5)
  assert.equal(room.myPicks(ann.id)[0].status, 'pending')
  assert.deepEqual(room.boardNow(), [])
  db.exec('DROP TRIGGER fail_ball')
  bowl(room, '0')
  assert.deepEqual(room.boardNow(), [{ ...ann, played: 1, points: 10 }])
})

test('older picks acquire cancellation status without changing earned or future points', (t) => {
  const { db, room, restart } = fixture(t)
  predict(room, ann, '0-5')
  bowl(room, 'W', 10)
  predict(room, ann, '6-10')
  // Recreate the old schema and an outstanding pick in the completed innings.
  db.exec('ALTER TABLE picks DROP COLUMN cancelled')
  db.prepare('INSERT INTO picks VALUES (1,1,3,?,?,?,NULL)').run(ann.id, ann.name, '11+')
  for (let i = 0; i < 2; i++) {
    const restored = restart()
    assert.deepEqual(restored.myPicks(ann.id).map((p) => p.status), [
      'correct', 'cancelled', 'pending',
    ])
    assert.deepEqual(restored.boardNow(), [{ ...ann, played: 1, points: 10 }])
  }
})
