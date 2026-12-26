// Starts no services. Run against local Wrangler only, using disposable fan data.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
const port = Number(process.env.KRIKBUZZ_TEST_PORT || 8787)
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535)
const base = 'http://127.0.0.1:' + port
const root = '/api/matches/demo'
const customers = Number(process.argv[2] || 2)
assert.ok(
  Number.isInteger(customers) && customers >= 2 && customers <= 50,
  'Choose 2 to 50 local viewers',
)
const openSockets = new Set()
async function api(path, body, token, status = 200) {
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
  })
  const packet = await response.json()
  assert.equal(response.status, status, path + ': ' + response.status + ' ' + (packet.error || ''))
  return packet
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(test, timeout = 14000) {
  const start = Date.now()
  while (!test()) {
    if (Date.now() - start > timeout) throw Error('Timeout: ' + test.toString())
    await wait(20)
  }
}
function connect(since) {
  const ws = new WebSocket(
    base.replace('http', 'ws') + '/ws?matchId=demo' + (since == null ? '' : '&since=' + since),
  )
  openSockets.add(ws)
  const log = { ws, balls: [], messages: [], chatLatency: [] }
  ws.onmessage = (e) => {
    const p = JSON.parse(e.data)
    if (p.type === 'ball') log.balls.push({ ...p, received: Date.now() })
    if (p.type === 'snapshot') log.snapshot = p
    if (p.type === 'chat') {
      log.messages.push(p.message)
      log.chatLatency.push(Date.now() - p.message.at)
    }
  }
  return log
}
try {
  assert.deepEqual(await api('/api/health'), { status: 'ok' })
  const match = (await api('/api/matches')).matches[0]
  assert.equal(match.id, 'demo')
  const id = randomUUID(),
    name = 'Local fan ' + id.slice(0, 4)
  const body = { name, email: id + '@example.com', password: randomUUID(), role: 'admin' }
  const { user } = await api('/api/auth/signup', body, null, 201)
  assert.equal(user.role, 'fan')
  assert.ok(!('password_hash' in user))
  await api('/api/auth/signup', body, null, 409)
  await api('/api/auth/login', { ...body, password: 'incorrect' }, null, 401)
  const { token } = await api('/api/auth/login', body)
  assert.equal((await api('/api/auth/me', null, token)).user.id, user.id)
  await api(root + '/simulate', {}, null, 401)
  await api(root + '/simulate', {}, token, 403)
  await api(root + '/predictions', {}, 'bad-token', 401)
  await api(root + '/balls?since=-1', null, null, 400)
  await api(root + '/chat', { text: 'hello' }, null, 401)
  for (const text of ['', '   ', '\u200b', 'a'.repeat(241), null, 42, ['hi'], {}, 'a\0b']) {
    await api(root + '/chat', { text }, token, 400)
  }
  const malformed = await fetch(base + root + '/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: '{"text":',
  })
  assert.equal(malformed.status, 400)
  console.log('OK: health, match, signup, login, fan-only signup, admin denial, cursor check')
  const fans = Array.from({ length: customers }, () => connect())
  await until(() => fans.every((f) => f.snapshot))
  const startSeq = Math.max(...fans.map((f) => f.snapshot.state.seq))
  // Keep the entire measured cohort online while a separate viewer reconnects.
  const away = connect()
  await until(() => away.snapshot)
  const last = away.snapshot.state.seq
  away.ws.close()
  let next
  for (let attempt = 0; attempt < 2; attempt++) {
    next = (await api('/api/matches')).matches[0].next
    try {
      const saved = await api(root + '/predictions', { ...next, bucket: '6-10' }, token)
      assert.equal(saved.status, 'pending')
      assert.equal(saved.points, null)
      break
    } catch (e) {
      if (attempt || !e.message.includes('closed')) throw e
    }
  }
  await api(root + '/predictions', { ...next, bucket: '11+' }, token, 409)
  await api(root + '/predictions', { ...next, bucket: 'other' }, token, 400)
  const second = fans[1]
  await api(root + '/chat', { text: 'you 1.d.i.0.t' }, token, 422)
  const accepted = []
  for (const text of ['Great match!', 'Killer yorker!', 'Six < four?', 'A'.repeat(240)]) {
    accepted.push(await api(root + '/chat', { text }, token))
  }
  await api(root + '/chat', { text: 'Too soon' }, token, 429)
  await until(() => fans.every((f) => f.messages.some((m) => m.id === accepted.at(-1).id)))
  for (const fan of fans) assert.deepEqual(fan.messages.filter((m) => m.name === name), accepted)
  const worstChat = Math.max(...fans.flatMap((fan) => fan.chatLatency))
  console.log('OK: four accepted messages per viewer. Worst local chat broadcast:', worstChat, 'ms.')
  assert.ok(worstChat < 1000)
  assert.ok((await api(root + '/ask', { question: 'Who is the top scorer?' })).answer)
  assert.match((await api(root + '/ask', { question: 'Weather tomorrow?' })).answer, /only answer/)
  console.log(
    'OK: predictions, duplicate prevention, chat broadcast, moderation, rate limit, grounded question and refusal',
  )
  await until(() => second.balls.at(-1)?.seq >= last + 2)
  const offline = await api(root + '/balls?since=' + last)
  const replay = connect(last)
  await until(() => replay.snapshot && replay.balls.some((b) => b.seq > replay.snapshot.state.seq))
  assert.deepEqual(replay.snapshot.messages.filter((m) => m.name === name), accepted)
  assert.ok(!replay.messages.some((m) => m.name === name))
  for (const set of [offline.balls, replay.balls]) {
    assert.ok(set.length >= 2)
    set.forEach((b, i) => assert.equal(b.seq, last + 1 + i))
  }
  assert.deepEqual(
    replay.balls.slice(0, offline.balls.length).map((b) => b.kind),
    offline.balls.map((b) => b.kind),
  )
  console.log('OK: HTTP catch-up, WebSocket replay, next live ball.')

  // A first-ball extra can extend an over. Allow two full overs including extras.
  const endsPick = (b) => b.game === next.game && b.innings === next.innings &&
    b.settled && (b.over === next.over || (b.cancelledLaterOvers && b.over < next.over))
  await until(() => second.balls.some(endsPick), 80000)
  const end = second.balls.find(endsPick)
  const cancelled = end.over !== next.over
  const exact = end.overRuns >= 6 && end.overRuns <= 10
  const status = cancelled ? 'cancelled' : exact ? 'correct' : 'adjacent'
  const points = cancelled ? 0 : exact ? 10 : 3
  const leader = end.state.leaders.find((row) => row.id === user.id)
  if (cancelled) assert.equal(leader, undefined)
  else {
    assert.deepEqual(end.awards['6-10'], { status, points })
    assert.equal(leader.points, points)
    assert.equal(leader.played, 1)
  }
  const restored = connect(end.seq - 1)
  await until(() => restored.snapshot)
  assert.equal(restored.balls[0].seq, end.seq)
  assert.deepEqual(restored.balls[0].awards, end.awards)
  const { picks } = await api(root + '/predictions?previous=1', null, token)
  const pick = picks.find((p) => p.game === next.game && p.innings === next.innings &&
    p.overNumber === next.over)
  assert.equal(pick.status, status)
  assert.equal(pick.points, points)
  if (restored.snapshot.state.game === next.game) {
    assert.deepEqual(restored.snapshot.state.leaders.find((l) => l.id === user.id), leader)
  }
  console.log('OK: prediction settlement, leaderboard and replayed result.')
  const count = 20
  await until(() => fans.every((f) => f.balls.at(-1)?.seq >= startSeq + count), 80000)
  const elapsed = []
  const expected = Array.from({ length: count }, (_, i) => startSeq + i + 1)
  for (const fan of fans) {
    assert.equal(fan.ws.readyState, WebSocket.OPEN)
    const delivered = fan.balls.filter((b) => b.seq > startSeq && b.seq <= startSeq + count)
    assert.deepEqual(delivered.map((b) => b.seq), expected)
    elapsed.push(...delivered.map((b) => b.received - b.at))
  }
  const sample = fans[0].balls.filter((b) => b.seq > startSeq).slice(0, count)
  const intervals = sample.slice(1).map((b, i) => b.at - sample[i].at)
  console.log('OK:', customers, 'clients x', count, 'ordered deliveries. Worst local latency:',
    Math.max(...elapsed), 'ms. Longest delivery interval:', Math.max(...intervals), 'ms.')
  assert.ok(Math.max(...elapsed) < 1000)
  console.log('All checks passed.')
} finally {
  for (const s of openSockets) s.close()
}
