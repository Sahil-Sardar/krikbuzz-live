import test from 'node:test'
import assert from 'node:assert/strict'
import { deliveryMetrics, record, summary } from '../checks/socket-metrics.mjs'
import { fixture } from './room-fixture.js'

test('only standalone balls before the snapshot are replay, and setup delays remain visible', () => {
  const log = { balls: [] }
  const ball = (seq) => JSON.stringify({ type: 'ball', at: 10000, seq })
  record(log, ball(9), 20000)
  record(log, JSON.stringify({ type: 'snapshot', state: { seq: 9 }, feed: [JSON.parse(ball(9))] }), 20001)
  record(log, ball(10), 20002)
  const early = deliveryMetrics([log], undefined, 20)
  assert.equal(early.replayed, 1)
  assert.equal(early.setup.count, 1)
  assert.equal(early.slow[0].seq, 10)
  assert.equal(early.slow[0].phase, 'setup')
  assert.equal(early.slow[0].latency, 10002)
  assert.equal(early.measured.count, 0)
})

test('the strict latency threshold applies during setup, the measured range and later live play', () => {
  const log = { balls: [] }
  record(log, '{"type":"snapshot"}', 0)
  for (const [seq, latency] of [[1, 1000], [2, 999.99], [3, 1000], [4, 1200]]) {
    const at = seq * 2750
    record(log, JSON.stringify({ type: 'ball', seq, at }), at + latency)
  }
  const result = deliveryMetrics([log], 1, 2)
  assert.equal(result.measured.count, 2)
  assert.equal(result.measured.max, 1000)
  assert.deepEqual(result.slow.map((s) => [s.seq, s.phase]), [[1, 'setup'], [3, 'measured'], [4, 'extra']])
  assert.deepEqual(summary(Array.from({ length: 20 }, (_, i) => i + 1)),
    { count: 20, mean: 10.5, p95: 19, max: 20 })
  assert.throws(() => record(log, '{"type":"ball"}', 30000), /timestamp/)
})

test('broadcast serializes once for 50 viewers without querying SQLite or waiting on individual sends', (t) => {
  const { room } = fixture(t)
  const sent = []
  const sql = t.mock.method(room.sql, 'exec')
  const packet = { toJSON: t.mock.fn(() => ({ type: 'ball', seq: 1 })) }
  for (let i = 0; i < 50; i++) room.peers.add({ send: (text) => sent.push(text) })
  room.broadcast(packet)
  assert.equal(packet.toJSON.mock.callCount(), 1)
  assert.equal(sql.mock.callCount(), 0)
  assert.deepEqual(sent, Array(50).fill('{"type":"ball","seq":1}'))
})
