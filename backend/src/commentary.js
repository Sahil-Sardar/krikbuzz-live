import { model } from './model.js'

const expressions = {
  0: 'Dot ball. No change to the score.',
  1: 'A single adds one to the total.',
  2: 'Two runs added to the total.',
  3: 'Three runs added to the score.',
  4: 'Four! A boundary for the batter.',
  6: 'Six! The ball clears the rope.',
  W: 'Wicket! The batter is out.',
  Wd: 'Wide. One extra, and another delivery due.',
  Nb: 'No-ball. One extra and the ball must be bowled again.',
}

export function commentary(b, line = expressions[b.kind]) {
  return (b.bowler ? b.bowler + ' to ' : '') + b.batter + ' · ' + line
}

// Each family describes only the given outcome. Rotate families and let
// Granite generate the wording within one of them. No names or totals in the prompt.
const calls = {
  0: [
    '(Dot ball|No run)[.!] (The score stays put|Nothing added)',
    '(No change to the score|Nothing off that one)[.!] (A dot ball|No run)',
    '(A dot ball|No runs) (for the batter|this time)',
  ],
  1: [
    '(A single|One run) (off that ball|to the batter)',
    '(One more|A single) (on the board|added to the total)',
    '(They take|The batters pick up) (one run|a single)',
  ],
  2: [
    '(Two runs|A pair of runs) (off that ball|to the batter)',
    '(Back for two|They get two)[.!] (Two more on the board|The score ticks along)',
    '(The batters|They) (pick up|take) two runs',
  ],
  3: [
    '(Three runs|Three more) (off that delivery|on the board)',
    '(They come back|Back they come) for (a third|three runs)',
    '(The batters|They) (pick up|take) three runs',
  ],
  4: [
    '(Four|That is four)! (A boundary for the batter|Four more on the board)',
    '(A fine|A lovely|A superb) (four|boundary for four)',
    '(Four runs|A boundary) (off that ball|for the batter)',
  ],
  6: [
    '(Six|That is six)! (Over the rope|All the way)',
    '(Over the rope|All the way) for (six|six runs)',
    '(A fine six|A superb six|Six runs)! (The ball clears the rope|Six more on the board)',
  ],
  W: [
    '(Wicket|Out)! (The batter departs|The batter has to go)',
    '(A breakthrough|That is out)! (A wicket falls|Down goes a wicket)',
    '(A wicket|Wicket) (for the fielding side|off this delivery)',
  ],
  Wd: [
    '(Wide|Wide ball)[.!] (One extra|An extra for the batting side)',
    '(A wide|That is wide)[.!] (One run added|The ball must be bowled again)',
    '(One extra|A run in extras) (for a wide|from that wide)',
  ],
  Nb: [
    '(No-ball|That is a no-ball)[.!] (One extra|An extra to the batting side)',
    '(A no-ball|No-ball)[.!] (One run added|The ball must be bowled again)',
    '(One extra|A run in extras) (for a no-ball|from that no-ball)',
  ],
}

// Keep the old, tightly checked vocabulary for caches saved by previous versions.
const outcomes = {
  0: /^(?:dot ball|no runs?)(?:[.! ,]+(?:no runs?|no change to the score))?$/i,
  1: /^(?:single|one run)(?: taken| added| scored)?$/i,
  2: /^(?:two runs?|double)(?: taken| added| scored)?$/i,
  3: /^three runs?(?: taken| added| scored)?$/i,
  4: /^four(?: runs?|[.! ,]+(?:a )?boundary(?: for the batter)?)?$/i,
  6: /^six(?: runs?|[.! ,]+the ball clears the rope)?$/i,
  W: /^(?:wicket(?: falls|[.! ,]+(?:the )?batter is out)?|(?:the )?batter is out)$/i,
  Wd: /^wide(?: ball)?(?:[.! ,]+one extra(?: run)?)?$/i,
  Nb: /^no[- ]ball(?:[.! ,]+one extra(?: run)?)?$/i,
}

export function validPhrase(kind, line) {
  if (!Object.hasOwn(calls, kind) || typeof line !== 'string' || !line || line.length > 80 ||
      /[^a-z .,!-]/i.test(line)) return false
  if (calls[kind].some((pattern) => new RegExp('^' + pattern + '[.!]$').test(line))) return true
  const fact = line.replace(/^(?:a |an |it is )?(?:lovely |great |brilliant |fine |beautiful |superb )?/i, '')
    .replace(/[.!]+$/, '')
  return outcomes[kind].test(fact)
}

// Cached commentary is optional. A malformed cache entry must never prevent
// the room from rebuilding its score from the stored deliveries.
export function cachedLines(kind, content) {
  if (typeof content !== 'string') return []
  if (!content.startsWith('[')) return validPhrase(kind, content) ? [content] : []
  try {
    const lines = JSON.parse(content)
    return [...new Set(lines.filter((line) => validPhrase(kind, line)))]
  } catch {
    return []
  }
}

export async function phrase(ai, kind, variant = 0) {
  const pattern = '^' + calls[kind][variant % calls[kind].length] + '[.!]$'
  const line = await model(
    ai, 'Write a lively cricket call. Only the supplied facts.',
    expressions[kind], 22, { type: 'json_schema', json_schema: { type: 'string', pattern } }, 0.85,
  )
  return validPhrase(kind, line) ? line : ''
}
