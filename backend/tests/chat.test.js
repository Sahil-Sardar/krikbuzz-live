import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './room-fixture.js'
import { moderate } from '../src/analysis.js'

const fan = { id: 'a', name: 'Asha' }
const other = { id: 'b', name: 'Asha' }
function watch(room) {
  const packets = []
  room.peers.add({ send: (s) => packets.push(JSON.parse(s)) })
  return packets
}

test('local moderation recognises disguised abuse without filtering ordinary cricket terms', async () => {
  for (const text of [
    'You IDIOT!', 'i.d.i.0.t', 'ＩＤＩＯＴ', 'you mooooron', 'f u c k you', 'a$$hole',
    'k!ll yourself', 'chut1ya', 'b\u200bitch', 'you are trash', 'stupid umpire',
    'f*ck off', 'SH*T', 'I will kill you', 'fuckoff',
  ]) assert.equal(await moderate(null, text), 'blocked', text)
  for (const text of [
    'Killer yorker!', 'India crushed the chase', 'A stupid shot, but a fine catch.',
    'That was a sick six!', 'We need 6 off 4', 'Classy batting', 'A hat-trick!',
    'What a comeback 🔥', 'क्या शानदार छक्का!', 'No trash talk please',
  ]) assert.equal(await moderate(null, text), 'safe', text)
})

test('malformed and unauthenticated attempts consume no storage or moderation calls', async (t) => {
  const { room, db } = fixture(t, { AI: { run: t.mock.fn() } })
  const packets = watch(room)
  assert.equal((await room.chat(null, 'Hello')).status, 401)
  for (const value of [null, 0, {}, [], '', ' \t ', '\u200b', '\u202eabc', '\ud800', 'a\0b', 'x'.repeat(241)]) {
    assert.equal((await room.chat(fan, value)).status, 400)
  }
  assert.equal(room.env.AI.run.mock.callCount(), 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chat_limits').get().n, 0)
  assert.deepEqual(packets, [])
})

test('rolling limit persists across restarts, counts blocked attempts and expires one slot at a time', async (t) => {
  let now = 100000
  t.mock.method(Date, 'now', () => now)
  const { room, db, restart } = fixture(t)
  assert.equal((await room.chat(fan, 'you idiot')).status, 422)
  for (let i = 1; i <= 4; i++) {
    now += 1000
    assert.ok((await room.chat(fan, 'Nice shot')).id)
  }
  const fresh = restart()
  now = 109999
  const before = db.prepare('SELECT total_changes() AS n').get().n
  assert.equal((await fresh.chat(fan, 'Sixth')).status, 429)
  assert.equal(db.prepare('SELECT total_changes() AS n').get().n, before)
  assert.ok((await fresh.chat(other, 'Independent window')).id)
  now = 110000
  assert.ok((await fresh.chat(fan, 'First slot free')).id)
  assert.equal((await fresh.chat(fan, 'Too soon')).status, 429)
  now = 111000
  assert.ok((await fresh.chat(fan, 'Second slot free')).id)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chat_limits').get().n, 2)
  assert.equal(JSON.parse(db.prepare('SELECT attempts FROM chat_limits WHERE uid=?').get(fan.id).attempts).length, 5)
})

test('parallel requests reserve only five slots before asynchronous moderation', async (t) => {
  const pending = []
  const AI = { run: () => new Promise((resolve) => pending.push(resolve)) }
  const { room, restart } = fixture(t, { AI })
  const packets = watch(room)
  const calls = Array.from({ length: 20 }, (_, i) => room.chat(fan, 'Play ' + i))
  assert.equal(pending.length, 5)
  assert.equal((await restart().chat(fan, 'After restart')).status, 429)
  assert.deepEqual(packets, [])
  for (const resolve of pending.reverse()) resolve({ response: 'SAFE' })
  const rows = await Promise.all(calls)
  assert.equal(rows.filter((m) => m.status === 429).length, 15)
  assert.equal(rows.filter((m) => m.id).length, 5)
  assert.deepEqual(packets.map((p) => p.message.id), [1, 2, 3, 4, 5])
  assert.deepEqual(restart().messages, packets.map((p) => p.message))
})

test('only explicit AI approval can publish and rejected bodies never enter the chat log', async (t) => {
  const AI = { run: t.mock.fn(async () => ({ response: 'BLOCK' })) }
  const { room, db, restart } = fixture(t, { AI })
  const packets = watch(room)
  assert.equal((await room.chat(fan, 'i.d.i.o.t')).status, 422)
  assert.equal(AI.run.mock.callCount(), 0)
  assert.equal((await room.chat(fan, 'Model rejected')).status, 422)
  AI.run.mock.mockImplementation(async () => ({ response: 'SAFE but ...' }))
  assert.match((await room.chat(fan, 'Invalid label')).error, /unavailable/)
  AI.run.mock.mockImplementation(async () => { throw Error('simulated failure') })
  assert.match((await room.chat(fan, 'Network failure')).error, /unavailable/)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 0)
  assert.deepEqual(packets, [])
  AI.run.mock.mockImplementation(async () => ({ response: 'SAFE' }))
  const message = await room.chat(fan, '  Great chase!  ')
  assert.equal(message.text, 'Great chase!')
  assert.deepEqual(packets, [{ type: 'chat', message }])
  assert.deepEqual(restart().messages, [message])
})

test('moderation timeout fails closed even if a late SAFE response arrives', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let release
  const AI = { run: () => new Promise((resolve) => { release = resolve }) }
  const { room, restart } = fixture(t, { AI })
  const packets = watch(room)
  const request = room.chat(fan, 'Pending check')
  t.mock.timers.tick(4201)
  const result = await request
  assert.equal(result.status, 422)
  assert.match(result.error, /unavailable/)
  release({ response: 'SAFE' })
  await Promise.resolve()
  assert.deepEqual(packets, [])
  assert.deepEqual(restart().messages, [])
})

test('history restores the latest 40 accepted messages once, in order, for each tab', async (t) => {
  const { room, restart } = fixture(t)
  const first = watch(room)
  const second = watch(room)
  for (let n = 1; n <= 45; n++) {
    const msg = await room.chat({ ...fan, id: String(n) }, 'Same message')
    assert.equal(msg.id, n)
  }
  assert.deepEqual(first, second)
  assert.equal(first.length, 45)
  const restored = restart()
  assert.deepEqual(restored.messages, first.slice(-40).map((p) => p.message))
  assert.equal((await restored.chat(fan, 'Next')).id, 46)
  assert.equal(restored.messages[0].id, 7)
})
