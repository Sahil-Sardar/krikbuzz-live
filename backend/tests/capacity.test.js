import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './room-fixture.js'
import { validPhrase } from '../src/analysis.js'
import { events } from '../src/cricket.js'

test('cold commentary is non-blocking, coalesced and durable, warm balls need only one insert', async (t) => {
  let finish
  const AI = { run: t.mock.fn(() => new Promise((resolve) => { finish = resolve })) }
  const { room, db, flush, restart } = fixture(t, { AI })
  const packets = []
  room.peers.add({ send: (text) => packets.push(JSON.parse(text)) })
  room.manual('1')
  room.manual('1')
  assert.equal(AI.run.mock.callCount(), 1)
  assert.deepEqual(packets.map((p) => p.source), ['data', 'data'])
  finish({ response: 'A single!' })
  await flush()
  const restored = restart()
  for (const [i, source] of ['ai', 'cached'].entries()) {
    const b = restored.feed[i]
    assert.equal(b.source, source)
    assert.equal(b.commentary, b.bowler + ' to ' + b.batter + ' · A single!')
    assert.equal(packets[i + 2].commentary, b.commentary)
    assert.equal(packets[i + 2].source, source)
  }
  const changes = () => db.prepare('SELECT total_changes() AS n').get().n
  const before = changes()
  restored.peers.add({ send() {} })
  assert.equal(restored.manual('1').source, 'cached')
  await flush()
  assert.equal(changes() - before, 1)
  assert.equal(AI.run.mock.callCount(), 1)
  assert.deepEqual(restored.history(0, 3, 3), restored.feed)
})

test('only outcome-specific lines can enter the shared cache', () => {
  const lines = ['Dot ball!', 'One run!', 'Two runs!', 'Three runs!', 'A lovely four!', 'Six!', 'Wicket!', 'Wide!', 'No-ball!']
  for (const [i, kind] of events.entries()) {
    for (const [j, line] of lines.entries()) assert.equal(validPhrase(kind, line), i === j, line)
  }
  for (const line of ['Four more for Sen', 'Four, another wicket!', 'Four through cover', 'Four! 100 up']) {
    assert.equal(validPhrase('4', line), false)
  }
})

test('timeouts back off, keep factual text and cannot publish late AI results', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 })
  let release
  const AI = { run: t.mock.fn(() => new Promise((resolve) => { release = resolve })) }
  const { room, flush, restart } = fixture(t, { AI })
  room.manual('6')
  t.mock.timers.tick(4201)
  await flush()
  release({ response: 'Six!' })
  room.manual('6')
  assert.equal(AI.run.mock.callCount(), 1)
  t.mock.timers.tick(600000)
  AI.run.mock.mockImplementation(async () => { throw Error('Quota exceeded') })
  room.manual('6')
  await flush()
  assert.equal(AI.run.mock.callCount(), 2)
  assert.equal((await room.chat({ id: 'f', name: 'Fan' }, 'Great batting')).status, 422)
  assert.deepEqual(restart().feed.map((b) => b.source), ['data', 'data', 'data'])
  assert.deepEqual(room.messages, [])
})

test('a rejected line cannot contaminate later deliveries or rewrite old commentary', async (t) => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const AI = { run: t.mock.fn(async () => ({ response: 'Four runs to win!' })) }
  const { room, flush, restart } = fixture(t, { AI })
  const first = structuredClone(room.manual('4'))
  await flush()
  assert.equal(room.templates.size, 0)
  now += 600000
  AI.run.mock.mockImplementation(async () => ({ response: 'Four!' }))
  room.manual('4')
  await flush()
  assert.equal(room.manual('4').source, 'cached')
  assert.equal(AI.run.mock.callCount(), 2)
  const history = restart().history(0, 3, 3)
  assert.deepEqual(history[0], first)
  assert.deepEqual(history.map((b) => b.source), ['data', 'ai', 'cached'])
})

test('retry after a scheduling failure cannot repeat a committed ball, even after manual play and restart', async (t) => {
  const { room, restart, storage } = fixture(t)
  const fail = t.mock.method(storage, 'setAlarm', async () => { throw Error('timer failed') })
  await assert.rejects(room.alarm({ scheduledTime: 1000 }), /timer failed/)
  fail.mock.restore()
  room.manual('0')
  const restored = restart()
  await storage.setAlarm(null)
  await restored.alarm({ scheduledTime: 1000, isRetry: true })
  assert.ok(await storage.getAlarm())
  assert.equal(restored.latest(), 2)
  await restored.alarm({ scheduledTime: 3750 })
  await restored.alarm({ scheduledTime: 1000 })
  assert.deepEqual(restored.history(0, 10, 10).map((b) => b.seq), [1, 2, 3])
})

test('a failed insert schedules quick recovery with no viewers and no skipped sequence', async (t) => {
  t.mock.method(Date, 'now', () => 1000)
  t.mock.method(console, 'error', () => {})
  const { room, db, storage } = fixture(t)
  db.exec("CREATE TRIGGER fail_ball BEFORE INSERT ON deliveries BEGIN SELECT RAISE(ABORT,'failed'); END")
  await room.alarm({ scheduledTime: 1000 })
  assert.equal(room.latest(), 0)
  assert.equal(await storage.getAlarm(), 1150)
  db.exec('DROP TRIGGER fail_ball')
  await room.alarm({ scheduledTime: 1150 })
  assert.equal(room.latest(), 1)
  assert.equal(await storage.getAlarm(), 3750)
})

test('timer repair keeps an existing schedule and resumes an overdue room immediately', async (t) => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const { room, storage } = fixture(t)
  await room.alarm({ scheduledTime: now })
  now += 2000
  await storage.setAlarm(null)
  await room.ensureRunning()
  assert.equal(await storage.getAlarm(), 3750)
  const setAlarm = t.mock.method(storage, 'setAlarm')
  await room.ensureRunning()
  assert.equal(setAlarm.mock.callCount(), 0)
  now += 300000
  await storage.setAlarm(null)
  await room.ensureRunning()
  assert.equal(await storage.getAlarm(), now)
  assert.equal(room.latest(), 1)
})

test('old delivery rows survive adding the alarm marker with commentary intact', async (t) => {
  const { db, room, restart } = fixture(t)
  const first = room.manual('Wd')
  db.exec('ALTER TABLE deliveries DROP COLUMN alarm_ms')
  const restored = restart()
  await restored.alarm({ scheduledTime: 20 })
  assert.deepEqual(restored.history(0, 1, 1), [first])
  assert.equal(restart().latest(), 2)
})

test('HTTP replay streams a fixed ordered range while more balls arrive, including empty ranges', async (t) => {
  const { room } = fixture(t, { WORKER_VERSION: { id: 'room-version' } })
  for (let i = 0; i < 810; i++) room.manual('1')
  const get = (since) => room.fetch(new Request('https://example.org/api/matches/demo/balls' + since))
  const response = await get('?since=22')
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  assert.equal(response.headers.get('X-Match-Room-Version'), 'room-version')
  room.manual('4')
  const { balls } = await response.json()
  assert.equal(balls.length, 788)
  assert.deepEqual(balls, room.history(22, 810, 810))
  assert.deepEqual(await (await get('?since=811')).json(), { balls: [] })
  assert.deepEqual(await (await get('?since=999')).json(), { balls: [] })
  assert.equal((await (await get('')).json()).balls.length, 811)
})
