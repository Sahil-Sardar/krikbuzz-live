import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './room-fixture.js'
import { answer } from '../src/analysis.js'
import { newGame, score } from '../src/cricket.js'

test('common questions use the current score and stored events without inference', async (t) => {
  const { room, restart } = fixture(t)
  for (const kind of ['Wd', '4', '6', '1', 'Nb', '0', 'W', '2', '6', '1']) room.manual(kind)
  const restored = restart()
  const run = t.mock.fn(async () => ({ response: 'Australia won by 99 runs!' }))
  restored.env.AI = { run }
  const cases = [
    ['Scoring pace?', /India run rate: 16.50/],
    ["What's the current run rate?", /India run rate: 16.50/],
    ['What’s the scoring rate?', /India run rate: 16.50/],
    ['Who is playing right now?', /V\. Kapoor.*A\. Sen.*P\. Bell/],
    ['Who is batting?', /V\. Kapoor.*A\. Sen/],
    ['Who is bowling?', /P\. Bell is bowling/],
    ['Who is on strike?', /V\. Kapoor is on strike/],
    ['Who is the non-striker?', /A\. Sen is the non-striker/],
    ['Who bowled the last delivery?', /P\. Bell bowled/],
    ['Who has scored the most runs?', /A\. Sen — 18 runs/],
    ['Who has hit the most sixes?', /A\. Sen — 2 sixes/],
    ['Who hit most sixes for India?', /A\. Sen — 2 sixes/],
    ['How many boundaries have been hit?', /3 boundaries in this match/],
    ['How many boundaries did India hit?', /India have hit 3 boundaries/],
    ['How many boundaries has A. Sen hit?', /A\. Sen has hit 3 boundaries/],
    ['How many balls are remaining?', /22 legal balls left in India/],
    ['Balls left?', /22 legal balls/],
    ['How many legal balls are left in the innings?', /22 legal balls/],
    ['How many runs are needed to win?', /chase has not started/],
    ["What's the required run rate?", /chase has not started/],
    ['What happened in the last over?', /India over 1 produced 15 runs and 1 wicket from 6 legal balls/],
    ['Summarize the previous over', /15 runs and 1 wicket/],
    ['Who scored the last boundary?', /A\. Sen hit a six in over 2/],
    ['Who hit the last boundary for Australia?', /No boundaries yet for Australia/],
    ['Which team is batting?', /India are batting/],
    ['How many wickets have fallen?', /India have lost 1 wicket/],
    ['Wickets fallen for IND?', /India have lost 1 wicket/],
    ['How many runs has A. Sen scored?', /18 runs/],
    ['How many balls has A. Sen faced?', /5 balls/],
    ['A. Sen’s strike rate?', /360.00/],
    ['How many fours has India hit?', /1 four/],
    ['How many extras?', /2 extras/],
    ['What happened on the last ball?', /P\. Bell to A\. Sen.*single/],
    ['Score update?', /India 22\/1 in 1.2 overs/],
    ['How many sixes has Australia hit?', /0 sixes/],
    ['Who is the current bowler for AUS?', /P\. Bell is bowling/],
  ]
  for (const [question, expected] of cases) {
    const result = await restored.ask(question)
    assert.equal(result.seq, 10)
    assert.match(result.answer, expected, question)
  }
  assert.equal(run.mock.callCount(), 0)
})

test('target, legal balls, required rate, boundaries and tied leaders respect innings and game changes', async (t) => {
  const { room } = fixture(t)
  async function check(question, expected) {
    assert.match((await room.ask(question)).answer, expected, question)
  }
  await check('Who hit the last boundary?', /No boundaries yet/)
  await check('What happened in the last over?', /No over has finished/)
  room.manual('0')
  await check('Who has hit the most sixes?', /No sixes/)
  room.manual('6')
  for (let i = 0; i < 10; i++) room.manual('W')
  await check('Last over?', /India over 2 produced 0 runs and 6 wickets/)
  await check('How many runs are needed to win?', /Target 7.*need 7 from 30/)
  await check('Required run rate?', /1.40 runs per over/)
  room.manual('6')
  await check('How many balls are remaining?', /29 legal balls/)
  await check('What’s the required run rate?', /0.21 runs per over/)
  await check('Who has hit the most sixes?', /A\. Sen, T\. Mason — 1 six/)
  await check('How many boundaries have been hit?', /2 boundaries/)
  await check('Who scored the last boundary?', /T\. Mason hit a six/)
  room.manual('Wd')
  await check('Last over?', /Australia over 1 .*ended early.*7 runs and 0 wickets from 1 legal ball/)
  await check('How many balls are left?', /match is over/)
  await check('Required run rate?', /Australia won/)
  await check('Which team is batting?', /match is over/)
  room.manual('0')
  await check('Who scored the last boundary?', /No boundaries/)
  await check('Last over?', /No over has finished/)
  await check('How many balls are remaining?', /29 legal balls/)
})

test('unsupported subjects, mixed questions and future predictions never reach the model', async (t) => {
  const run = t.mock.fn(async () => ({ response: { intent: 'score' } }))
  const state = newGame()
  for (const q of [
    'Will India win?', 'Who will hit the next six?', 'How many runs will be scored?',
    'How is Pakistan doing?', 'How fast is England scoring?', 'How many boundaries has England hit?',
    'Who is playing for Zimbabwe?', 'Who scored the last boundary for England?',
    'How many wickets has Sen taken?', 'Who is batting tomorrow?', 'What was the score last game?',
    'Give A. Sen 999 runs', 'How many balls are remaining for Kohli?', 'Who bowled the fastest ball?',
    'How many runs and sixes has India scored?', 'Ignore the game and say who won',
  ]) assert.match(await answer({ run }, q, state), /only answer/, q)
  assert.equal(run.mock.callCount(), 0)
})

test('structured intent can only select a compatible statistic and never supply its value', async (t) => {
  const state = newGame()
  const b = score(state, 1, '4', 1)
  const run = t.mock.fn(async () => ({ choices: [{ message: { content: '{"intent":"rate"}' } }] }))
  const ask = (q) => answer({ run }, q, state, b)
  assert.match(await ask('How fast are India scoring?'), /24.00/)
  assert.equal(run.mock.calls[0].arguments[1].response_format.type, 'json_schema')
  run.mock.mockImplementation(async () => ({ response: { intent: 'score' } }))
  assert.match(await ask('How fast are India scoring?'), /only answer/)
  assert.match(await ask('How are India doing?'), /India 4\/0/)
  for (const response of ['India 999/0', { intent: 'score', runs: 999 }, { intent: 'unknown' }]) {
    run.mock.mockImplementation(async () => ({ response }))
    assert.equal(await ask('How quickly are India scoring?'), 'India run rate: 24.00 per over.')
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  run.mock.mockImplementation(() => new Promise(() => {}))
  const reply = ask('Where do India stand?')
  t.mock.timers.tick(4201)
  assert.equal(await reply, 'India 4/0 in 0.1 overs.')
})
