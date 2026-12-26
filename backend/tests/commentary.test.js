import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './room-fixture.js'
import { phrase, validPhrase } from '../src/commentary.js'
import { events } from '../src/cricket.js'

const samples = {
  0: ['Dot ball! Nothing added!', 'Nothing off that one! A dot ball!', 'No runs this time!'],
  1: ['One run to the batter!', 'One more added to the total!', 'The batters pick up a single!'],
  2: ['Two runs to the batter!', 'Back for two! Two more on the board!', 'The batters pick up two runs!'],
  3: ['Three runs on the board!', 'They come back for three runs!', 'The batters take three runs!'],
  4: ['Four! A boundary for the batter!', 'A fine four!', 'Four runs for the batter!'],
  6: ['Six! All the way!', 'Over the rope for six!', 'Six runs! The ball clears the rope!'],
  W: ['Out! The batter has to go!', 'That is out! A wicket falls!', 'Wicket for the fielding side!'],
  Wd: ['Wide! One extra!', 'That is wide! The ball must be bowled again!', 'One extra for a wide!'],
  Nb: ['That is a no-ball! One extra!', 'No-ball! The ball must be bowled again.', 'One extra for a no-ball!'],
}

test('three structured variations for each outcome are valid only for that outcome', async () => {
  for (const kind of events) {
    for (const [variant, line] of samples[kind].entries()) {
      const ai = { run: async (_, opts) => {
        assert.equal(opts.response_format.type, 'json_schema')
        const schema = opts.response_format.json_schema
        assert.equal(schema.type, 'string')
        assert.match(line, new RegExp(schema.pattern))
        return { choices: [{ message: { content: JSON.stringify(line) }, finish_reason: 'stop' }] }
      } }
      assert.equal(await phrase(ai, kind, variant), line)
      for (const other of events) assert.equal(validPhrase(other, line), kind === other)
    }
  }
})

test('fake facts, wrong outcomes, markup and truncated generations fail validation', async () => {
  for (const text of [
    'India won by 7 wickets!', 'Six! Over midwicket!', 'Four through cover!', 'A fine four!',
    'Six! That brings up the century!', 'Six! Dropped by Bell!', 'Six! Over the rope! 88/1',
    'Six! Over the rope!\nWin!', '<b>Six!</b>', 'Six! All the way! Umpire signals a no-ball.',
    'Six! A catch in the crowd!', 'Six! All the way!\u202e',
  ]) {
    assert.equal(await phrase({ run: async () => ({ response: JSON.stringify(text) }) }, '6'), '')
  }
  for (const result of [
    { response: { line: 'Six!', result: 'India won!' } },
    { response: '"Six!' },
    { choices: [{ finish_reason: 'length', message: { content: '"Six!"' } }] },
  ]) assert.equal(await phrase({ run: async () => result }, '6'), '')
})

test('pools survive restarts, rotate while idle and keep exact names, sources and historical lines', async (t) => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const run = t.mock.fn(async (_, opts) => {
    const pattern = new RegExp(opts.response_format.json_schema.pattern)
    return { response: Object.values(samples).flat().find((line) => pattern.test(line)) }
  })
  const { room, restart, flush } = fixture(t, { AI: { run } })
  const sequence = ['0', '1', '2', 'Wd', '3', '4', '6', 'Nb', 'W']
  for (let i = 0; i < 3; i++) {
    for (const kind of sequence) {
      const b = room.manual(kind)
      assert.equal(b.source, i === 0 ? 'data' : 'cached')
      await flush()
      assert.equal(b.source, 'ai')
      assert.equal(b.commentary, b.bowler + ' to ' + b.batter + ' · ' + samples[kind][i])
      now += 6000
    }
  }
  const restored = restart()
  for (let i = 0; i < 3; i++) {
    for (const kind of sequence) {
      now += 6000
      const b = restored.manual(kind)
      assert.equal(b.source, 'cached')
      assert.equal(b.commentary, b.bowler + ' to ' + b.batter + ' · ' + samples[kind][i])
    }
  }
  assert.equal(run.mock.callCount(), 27)
  assert.deepEqual(restored.history(0, 27, 27), room.feed)
  assert.deepEqual(restart().history(0, 54, 54), restored.history(0, 54, 54))
})

test('active viewers get paced fresh generation and a failed refresh preserves the original cached line', async (t) => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const run = t.mock.fn(async (_, opts) => ({
    response: samples[4].find((s) => new RegExp(opts.response_format.json_schema.pattern).test(s)),
  }))
  const { room, flush } = fixture(t, { AI: { run } })
  const packets = []
  room.peers.add({ send: (text) => packets.push(JSON.parse(text)) })
  for (let i = 0; i < 10; i++) {
    const b = room.manual('4')
    assert.equal(packets.at(-1).type, 'ball')
    assert.equal(packets.at(-1).seq, b.seq)
    await flush()
    assert.equal(b.source, i % 2 === 0 ? 'ai' : 'cached')
    now += 2750
  }
  assert.equal(run.mock.callCount(), 5)
  run.mock.mockImplementation(async () => ({ response: 'India won!' }))
  const before = structuredClone(room.manual('4'))
  await flush()
  assert.equal(before.source, 'cached')
  assert.deepEqual(room.history(10, 11, 1)[0], before)
  assert.equal(packets.at(-1).type, 'ball')
  now += 2750
  room.manual('4')
  assert.equal(run.mock.callCount(), 6)
  now += 15000
  room.manual('4')
  await flush()
  assert.equal(run.mock.callCount(), 7)
})

test('a single legacy cached line stays usable and does not rewrite old events', async (t) => {
  const { db, room, restart } = fixture(t)
  const original = structuredClone(room.manual('1'))
  db.prepare('INSERT INTO phrases(kind,content) VALUES (?,?)').run('4', 'A lovely four!')
  db.prepare('INSERT INTO phrases(kind,content) VALUES (?,?)').run('6', '["broken"')
  db.prepare('INSERT INTO phrases(kind,content) VALUES (?,?)').run('W', '["Six!","India won!"]')
  const restored = restart()
  assert.equal(restored.templates.size, 1)
  restored.env.AI = { run: async () => ({ response: 'A fine four!' }) }
  assert.equal(restored.manual('4').source, 'cached')
  assert.deepEqual(restored.history(0, 1, 1)[0], original)
})
