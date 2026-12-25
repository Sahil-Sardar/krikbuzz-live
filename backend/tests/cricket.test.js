import test from 'node:test'
import assert from 'node:assert/strict'
import { newGame, score, points, nextPick, rate, overs, draw } from '../src/cricket.js'
import { answer, approved, phrase } from '../src/analysis.js'
function play(list) {
  const state = newGame()
  const balls = list.map((k, i) => score(state, i + 1, k, i))
  return { state, balls, last: balls.at(-1) }
}
test('only legal balls count; wides and no-balls still add runs', () => {
  const { state, last } = play(['Wd', '4', 'Nb', '1', '0', '6', 'W', '3'])
  const a = state.sides[0]
  assert.deepEqual(
    [a.legal, a.runs, a.extras, a.wickets, rate(a), overs(a.legal), last.overRuns],
    [6, 16, 2, 1, '16.00', '1.0', 16],
  )
})
test('an extra on the first delivery also locks the over', () => {
  const s = newGame()
  assert.equal(nextPick(s).over, 1)
  const b = score(s, 1, 'Wd', 0)
  assert.equal(nextPick(s, b).over, 2)
})
test('boundaries, neighbouring buckets and missed predictions', () => {
  assert.deepEqual(
    [5, 6, 10, 11].map((n) => points('0-5', n)),
    [10, 3, 3, 0],
  )
  assert.deepEqual(
    [5, 10, 11].map((n) => points('11+', n)),
    [0, 3, 10],
  )
})
test('chase ends at target and the next game begins with a new id', () => {
  const { state, last } = play([...Array(30).fill('0'), '1'])
  assert.ok(state.finished && last.settled)
  assert.match(state.result, /Australia/)
  assert.equal(score(state, 32, '2', 32).game, 2)
  assert.equal(state.sides[0].runs, 2)
})
test('ties and ten wickets both end an innings', () => {
  assert.equal(play(Array(60).fill('0')).state.result, 'Match tied')
  assert.equal(play(Array(10).fill('W')).state.innings, 2)
})
test('replaying saved events reconstructs the full score', () => {
  const s = newGame(),
    events = []
  for (let i = 1; i <= 105; i++) events.push(score(s, i, draw(events.at(-1)), i))
  const rebuilt = newGame(s.game)
  for (const e of events.filter((e) => e.game === s.game)) score(rebuilt, e.seq, e.kind, e.at)
  assert.deepEqual(rebuilt, s)
})
test('a model cannot insert a made-up run total', async () => {
  const ai = { run: async () => ({ response: '999 runs' }) }
  const { state, last } = play(['4', '0'])
  assert.equal(await answer(ai, 'Top scorer?', state, last), 'A. Sen — 4 runs.')
  assert.equal(await approved(ai, 'hello'), false)
  assert.equal(await phrase(ai, '4'), '')
})
test('successful model paths with a test double', async () => {
  const ai = (response) => ({ run: async () => ({ response }) })
  assert.equal(await approved(ai('SAFE'), 'Great!'), true)
  assert.equal(await approved(ai('BLOCK'), 'Great!'), false)
  assert.equal(await phrase(ai('A lovely four!'), '4'), 'A lovely four!')
  const { state, last } = play(['1'])
  assert.match(await answer(ai('rate'), 'Scoring pace?', state, last), /6.00/)
})
test('when the sixth legal ball is bowled strike changes, wides do not finish the over', () => {
  const { balls } = play(['0', '0', '0', '0', '0', 'Wd', '0', '1'])
  assert.equal(balls[5].settled, false)
  assert.equal(balls[6].settled, true)
  assert.equal(balls[7].batter, 'K. Roy')
})
test('a closed game starts at over 1 of a fresh game', () => {
  const { state, last } = play(Array(60).fill('0'))
  assert.deepEqual(nextPick(state, last), { game: 2, innings: 1, over: 1 })
})
