// Deterministic scoring: neither randomness nor an LLM can change a saved ball.
export const OVERS = 5
export const BUCKETS = ['0-5', '6-10', '11+']
const squads = [
  [
    'A. Sen',
    'K. Roy',
    'V. Kapoor',
    'R. Jade',
    'S. Rao',
    'H. Verma',
    'P. Gill',
    'Y. Shah',
    'D. Patel',
    'N. Kumar',
    'B. Das',
  ],
  [
    'T. Mason',
    'J. Lee',
    'M. Cole',
    'C. Blake',
    'S. Green',
    'D. West',
    'A. Walsh',
    'G. King',
    'N. Wood',
    'P. Bell',
    'B. Hill',
  ],
]
export function innings(side) {
  return {
    team: side === 0 ? 'India' : 'Australia',
    runs: 0,
    wickets: 0,
    legal: 0,
    extras: 0,
    strike: 0,
    other: 1,
    overRuns: 0,
    players: squads[side].map((name) => ({
      name,
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      out: false,
    })),
  }
}
export function newGame(game = 1) {
  return { game, innings: 1, sides: [innings(0), innings(1)], finished: false, result: '' }
}
export const bucket = (total) => (total < 6 ? '0-5' : total < 11 ? '6-10' : '11+')
export function points(pick, total) {
  const distance = Math.abs(BUCKETS.indexOf(pick) - BUCKETS.indexOf(bucket(total)))
  return [10, 3, 0][distance]
}
export const overs = (legal) => Math.floor(legal / 6) + '.' + (legal % 6)
export const rate = (side) => (side.legal ? ((6 * side.runs) / side.legal).toFixed(2) : '0.00')
// Use the fielding XI in reverse order. Deriving the index from legal balls
// also restores the rotation when replaying deliveries saved before bowling.
export function currentBowler(state) {
  if (state.finished) return null
  const batting = state.sides[state.innings - 1]
  const fielding = state.sides[2 - state.innings]
  const overIndex = Math.floor(batting.legal / 6)
  return fielding.players.at(-1 - overIndex).name
}

export const events = ['0', '1', '2', '3', '4', '6', 'W', 'Wd', 'Nb']
const bag = [
  '0',
  '0',
  '0',
  '0',
  '0',
  '0',
  '1',
  '1',
  '1',
  '1',
  '1',
  '1',
  '2',
  '2',
  '2',
  '3',
  '4',
  '4',
  '4',
  '6',
  '6',
  'W',
  'W',
  'Wd',
  'Nb',
]
export function draw(last) {
  // At most one extra in a row keeps the length of this demo bounded.
  const n = bag.length - (last && !last.legal ? 2 : 0)
  return bag[Math.floor(Math.random() * n)]
}

export function nextPick(state, last) {
  const { game, innings: inn, finished } = state
  if (finished) return { game: game + 1, innings: 1, over: 1 }
  if (!last || last.innings !== inn) return { game, innings: inn, over: 1 }
  if (last.over < OVERS) return { game, innings: inn, over: last.over + 1 }
  if (inn === 1) return { game, innings: 2, over: 1 }
  return { game: game + 1, innings: 1, over: 1 }
}

// Mutate only the in-memory score. Persist the returned event before broadcasting.
export function score(state, seq, kind, at) {
  if (state.finished) Object.assign(state, newGame(state.game + 1))
  if (!events.includes(kind)) throw Error('Unknown delivery')
  const inn = state.innings
  const side = state.sides[inn - 1]
  const batter = side.players[side.strike]
  const bowler = currentBowler(state)
  const over = Math.floor(side.legal / 6) + 1
  const ballNo = (side.legal % 6) + 1
  const legal = kind !== 'Wd' && kind !== 'Nb'
  const wicket = kind === 'W'
  const runs = !legal ? 1 : wicket ? 0 : Number(kind)
  if (legal) {
    side.legal++
    batter.balls++
    batter.runs += runs
    if (runs === 4) batter.fours++
    if (runs === 6) batter.sixes++
  } else side.extras++
  side.runs += runs
  side.overRuns += runs
  if (wicket) {
    batter.out = true
    side.wickets++
    if (side.wickets < 10) side.strike = side.wickets + 1
  }
  function swap() {
    ;[side.strike, side.other] = [side.other, side.strike]
  }
  if (legal && runs % 2) swap()
  const overEnd = legal && side.legal % 6 === 0
  const chaseWon = inn === 2 && side.runs > state.sides[0].runs
  const end = side.wickets >= 10 || side.legal === OVERS * 6 || chaseWon
  const ball = {
    type: 'ball',
    matchId: 'demo',
    seq,
    game: state.game,
    innings: inn,
    over,
    ball: ballNo,
    kind,
    runs,
    legal,
    wicket,
    batter: batter.name,
    bowler,
    at,
    total: side.runs,
    wickets: side.wickets,
    overs: overs(side.legal),
    runRate: rate(side),
    overRuns: side.overRuns,
    settled: overEnd || end,
  }
  if (overEnd) {
    swap()
    side.overRuns = 0
  }
  if (end && inn === 1) state.innings = 2
  if (end && inn === 2) {
    state.finished = true
    const margin = state.sides[0].runs - side.runs
    state.result = chaseWon
      ? 'Australia won by ' + (10 - side.wickets) + ' wickets'
      : margin
        ? 'India won by ' + margin + ' runs'
        : 'Match tied'
  }
  return ball
}
