import { useState, useEffect, useRef } from 'react'
import { Brand, Icon, Flag, Stadium } from './Art'
import { useLive, api, match } from './live'
const nav = ['Match centre', 'Scorecard', 'Leaderboard']
const time = (at) =>
  new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
function Dot({ kind }) {
  return <span className={'dot k' + kind}>{kind === '0' ? '•' : kind}</span>
}
function Score({ state: s, feed, status }) {
  const batting = s.sides[s.innings - 1]
  const last = feed.at(-1)
  const overNumber = last?.innings === s.innings ? last.over : 1
  const over = feed.filter((b) => b.over === overNumber && b.innings === s.innings)
  const left = 6 - over.filter((b) => b.legal).length
  const summary = s.finished
    ? s.result
    : s.innings === 1
      ? 'India batting first'
      : 'Australia need ' +
        (s.sides[0].runs + 1 - batting.runs) +
        ' off ' +
        (30 - batting.legal) +
        ' balls'
  return (
    <section className="score box" aria-label="Live scoreboard">
      <div className="hero">
        <Stadium />
        <div className="heroContent">
          <div className="kicker">
            <span className={'status ' + status}>
              <i />
              {status}
            </span>
            5 overs <b>·</b> Demo match #{s.game}
          </div>
          <div className="scores">
            {s.sides.map((side, i) => {
              const active = s.innings === i + 1 && !s.finished
              return (
                <div key={side.team} className={'team ' + (active ? 'active' : '')}>
                  <Flag team={side.team} />
                  <span>{side.team}</span>
                  {i === 1 && s.innings === 1 ? (
                    <small>Yet to bat</small>
                  ) : (
                    <>
                      <strong>
                        {side.runs}/{side.wickets}
                      </strong>
                      <small>({side.overs})</small>
                    </>
                  )}
                </div>
              )
            })}
          </div>
          <div className="summary" aria-live="polite">
            {summary}
            <span>
              CRR &nbsp;<b>{batting.runRate}</b>
            </span>
          </div>
        </div>
      </div>
      {!s.finished && (
        <div className="on-field">
          {[batting.strike, batting.other].map((index, i) => {
            const player = batting.players[index]
            return (
              <div key={player.name}>
                <small>{i === 0 ? 'On strike' : 'Non-striker'}</small>
                <strong>{player.name}{i === 0 && <span aria-hidden="true"> *</span>}</strong>
                <span aria-label={player.runs + ' runs off ' + player.balls + ' balls'}>
                  {player.runs} ({player.balls})
                </span>
              </div>
            )
          })}
          <div>
            <small>Bowler</small>
            <strong>{s.currentBowler || '—'}</strong>
          </div>
        </div>
      )}
      <div className="over">
        <strong>Over {overNumber}</strong>
        <div className="balls">
          {over.map((b) => (
            <Dot key={b.seq} kind={b.kind} />
          ))}
          {Array.from({ length: left }, (_, i) => (
            <span key={'blank' + i} className="dot empty" />
          ))}
        </div>
        <strong>{over.at(-1)?.overRuns || 0} runs</strong>
      </div>
    </section>
  )
}
function Commentary({ feed }) {
  const [filter, select] = useState('All')
  const items = feed
    .filter(
      (b) => filter === 'All' || (filter === 'Wickets' ? b.wicket : ['4', '6'].includes(b.kind)),
    )
    .reverse()
  return (
    <section className="box">
      <div className="heading">
        <h2>Commentary</h2>
        <div className="filters">
          {['All', 'Boundaries', 'Wickets'].map((x) => (
            <button key={x} aria-pressed={x === filter} onClick={() => select(x)}>
              {x}
            </button>
          ))}
        </div>
      </div>
      <div className="feed">
        {!items.length && (
          <p className="muted blank">
            Waiting for {filter === 'All' ? 'the first ball' : filter.toLowerCase()}…
          </p>
        )}
        {items.map((b) => (
          <article key={b.seq}>
            <div className="num">
              {b.over - 1}.{b.ball}
              <small>{b.innings === 1 ? 'IND' : 'AUS'}</small>
            </div>
            <Dot kind={b.kind} />
            <div className="delivery">
              <strong>{b.bowler ? b.bowler + ' to ' : ''}{b.batter}</strong>{' '}
              {b.source !== 'data' && (
                <span className="ai">{b.source === 'cached' ? 'AI · cached' : 'AI'}</span>
              )}
              <p>{b.commentary.split(' · ').at(-1)}</p>
            </div>
            <b className="total">
              {b.total}/{b.wickets}
            </b>
          </article>
        ))}
      </div>
    </section>
  )
}
function Scorecard({ s }) {
  return (
    <section className="box">
      <div className="heading">
        <h2>Scorecard</h2>
      </div>
      {s.sides.map((t, i) => (
        <div className="tablewrap" key={t.team}>
          <h3>
            {t.team} · {t.runs}/{t.wickets} ({t.overs})
          </h3>
          {s.innings < i + 1 ? (
            <p className="muted">Yet to bat</p>
          ) : (
            <>
              <table>
                <thead>
                  <tr>
                    {['Batter', 'R', 'B', '4s', '6s', 'SR'].map((x) => (
                      <th key={x}>{x}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {t.players.map(
                    (p, j) =>
                      (p.balls || j === t.strike || j === t.other) && (
                        <tr key={p.name}>
                          <td>
                            {p.name}
                            {p.out
                              ? ' · out'
                              : s.innings === i + 1 && !s.finished && j === t.strike
                                ? ' *'
                                : ''}
                          </td>
                          <td>
                            <b>{p.runs}</b>
                          </td>
                          <td>{p.balls}</td>
                          <td>{p.fours}</td>
                          <td>{p.sixes}</td>
                          <td>{p.balls ? ((100 * p.runs) / p.balls).toFixed(1) : '—'}</td>
                        </tr>
                      ),
                  )}
                </tbody>
              </table>
              <p className="muted">
                Extras {t.extras} · Run rate {t.runRate}
              </p>
            </>
          )}
        </div>
      ))}
    </section>
  )
}
function Board({ s, uid }) {
  return (
    <section className="box">
      <div className="heading">
        <h2>Leaderboard</h2>
        <span className="muted">Match #{s.game}</span>
      </div>
      {s.leaders.length ? (
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Fan</th>
                <th>Overs</th>
                <th>Points</th>
              </tr>
            </thead>
            <tbody>
              {s.leaders.map((l, i) => (
                <tr key={l.id}>
                  <td>
                    {i + 1}. {l.name}
                    {l.id === uid ? ' (you)' : ''}
                  </td>
                  <td>{l.played}</td>
                  <td>
                    <b>{l.points}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="blank muted">
          The first scored prediction puts a fan on the board. Make your pick before the next over
          starts.
        </p>
      )}
    </section>
  )
}
function Prediction({ s, session, open }) {
  const [pick, choose] = useState('')
  const [mine, store] = useState([])
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const { game, innings, over } = s.next
  const token = session?.token
  const saved = mine.find((x) => x.game === game && x.innings === innings && x.overNumber === over)
  const prev = mine.filter((x) => x.points != null).at(-1)
  useEffect(() => {
    let active = true
    choose('')
    fail('')
    store([])
    if (token)
      api(match + '/predictions', null, token)
        .then((r) => {
          if (active) store(r.picks)
        })
        .catch((e) => {
          if (active) fail(e.message)
        })
    return () => {
      active = false
    }
  }, [game, innings, over, token])
  async function enter() {
    if (!session) return open()
    if (!pick) return fail('Choose a run range first.')
    wait(true)
    fail('')
    try {
      const r = await api(match + '/predictions', { ...s.next, bucket: pick }, token)
      store((prev) => [...prev, { ...r, overNumber: r.over }])
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <section className="box prediction">
      <div className="title">
        <span className="symbol">
          <Icon name="target" size={20} />
        </span>
        <h2>Predict the over</h2>
        <button aria-label="Scoring rules" className="help" onClick={() => open('rules')}>
          <Icon name="help" />
        </button>
      </div>
      <p>
        How many runs will <b>{innings === 1 ? 'India' : 'Australia'}</b> score in{' '}
        <b>over {over}</b>
        {game !== s.game ? ' of the next match' : ''}?
      </p>
      <div className="options">
        {['0-5', '6-10', '11+'].map((x) => (
          <button
            key={x}
            aria-pressed={(saved?.bucket || pick) === x}
            disabled={!!saved || busy}
            onClick={() => {
              choose(x)
              fail('')
            }}
          >
            {x.replace('-', '–')}
          </button>
        ))}
      </div>
      <button className="primary full" onClick={enter} disabled={busy || !!saved}>
        {saved ? (
          <>
            <Icon name="lock" size={16} />
            Prediction locked
          </>
        ) : busy ? (
          'Saving…'
        ) : session ? (
          'Lock prediction'
        ) : (
          'Sign in to predict'
        )}
        {!saved && <Icon name="arrow" size={16} />}
      </button>
      {error && <p role="alert">{error}</p>}
      <small>
        {prev
          ? 'Last pick · ' + prev.points + ' pts'
          : 'Exact range +10 pts   ·   Adjacent range +3 pts'}
      </small>
    </section>
  )
}
function Room({ messages, open, session, s }) {
  const [ask, toggle] = useState(false)
  const [text, edit] = useState({ chat: '', ask: '' })
  const [questions, add] = useState([])
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const box = useRef(null)
  const channel = ask ? 'ask' : 'chat'
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [ask, questions, messages])
  async function send(value) {
    if (!ask && !session) return open()
    if (busy || !value.trim()) return
    fail('')
    wait(true)
    try {
      const r = await api(
        match + '/' + channel,
        ask ? { question: value } : { text: value },
        session?.token,
      )
      if (ask) add((list) => [...list.slice(-7), { question: value, answer: r.answer, seq: r.seq }])
      edit((old) => ({ ...old, [channel]: '' }))
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <section className="box room">
      <div className="roomnav">
        {['Fan chat', 'Ask the match'].map((label, i) => (
          <button
            key={i}
            disabled={busy}
            onClick={() => {
              toggle(!!i)
              fail('')
            }}
            aria-pressed={ask === !!i}
          >
            <Icon name={i ? 'stars' : 'chat'} size={17} />
            {label}
          </button>
        ))}
      </div>
      <div className="messages" ref={box} role="log">
        {ask ? (
          questions.length ? (
            questions.map((x, i) => (
              <div className="qa" key={i}>
                <strong>{x.question}</strong>
                <p>{x.answer}</p>
                <small>As of delivery #{x.seq}</small>
              </div>
            ))
          ) : (
            <div className="prompts">
              <b>Ask about this match</b>
              {['Who is the top scorer?', 'What is the run rate?', 'What is the target?'].map(
                (q) => (
                  <button disabled={busy} key={q} onClick={() => send(q)}>
                    {q} <Icon name="arrow" size={14} />
                  </button>
                ),
              )}
            </div>
          )
        ) : messages.length ? (
          messages.map((m) => (
            <div className="message" key={m.id}>
              <span className="avatar">{m.name.slice(0, 1).toUpperCase()}</span>
              <div>
                <strong>{m.name}</strong>
                <time>{time(m.at)}</time>
                <p>{m.text}</p>
              </div>
            </div>
          ))
        ) : (
          <div className="emptychat">
            <div>
              <Icon name="chat" size={27} />
            </div>
            <b>Start the conversation</b>
            <p>Share your take on the match.</p>
          </div>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <form
        className="send"
        onSubmit={(e) => {
          e.preventDefault()
          send(text[channel])
        }}
      >
        <input
          aria-label={ask ? 'Question' : 'Chat message'}
          value={text[channel]}
          maxLength={240}
          onChange={(e) => edit({ ...text, [channel]: e.target.value })}
          placeholder={
            busy
              ? 'One moment…'
              : ask
                ? 'Ask a question…'
                : session
                  ? 'Write a message…'
                  : 'Sign in to chat'
          }
          readOnly={!ask && !session}
          onClick={() => {
            if (!session && !ask) open()
          }}
        />
        <button aria-label="Send" disabled={busy}>
          <Icon name="send" size={17} />
        </button>
      </form>
      <small>
        {s.ai
          ? 'AI lines labelled · data fallback available'
          : 'Local mode · rule-based replies & moderation'}
      </small>
    </section>
  )
}
function Dialog({ mode, open, session, save }) {
  const ref = useRef(null)
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const signup = mode === 'signup'
  useEffect(() => {
    ref.current.showModal()
  }, [])
  async function auth(e) {
    e.preventDefault()
    const body = Object.fromEntries(new FormData(e.currentTarget))
    wait(true)
    fail('')
    try {
      const res = await api('/api/auth/' + mode, body)
      save(res)
      open(null)
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <dialog ref={ref} aria-labelledby="dialog-title" onCancel={() => open(null)}>
      <button className="close" aria-label="Close" onClick={() => open(null)}>
        <Icon name="close" />
      </button>
      {mode === 'rules' ? (
        <>
          <h2 id="dialog-title">How predictions work</h2>
          <p>
            Pick the next over’s total before its first delivery. Each fan gets one pick. Extras
            count too.
          </p>
          <p>
            Earn 10 points for the correct range, 3 for a neighbouring range and 0 otherwise. Points
            reset with each new match.
          </p>
        </>
      ) : session ? (
        <>
          <h2 id="dialog-title">{session.user.name}</h2>
          <p>
            {session.user.role} · {session.user.email}
          </p>
          <p>
            <small>
              Account ID
              <br />
              {session.user.id}
            </small>
          </p>
          <button
            className="primary full"
            onClick={() => {
              save(null)
              open(null)
            }}
          >
            Sign out
          </button>
        </>
      ) : (
        <form onSubmit={auth}>
          <h2 id="dialog-title">{signup ? 'Create a fan account' : 'Sign in'}</h2>
          <p>Make predictions and join the match chat.</p>
          {signup && (
            <label>
              Display name
              <input name="name" maxLength="80" required autoComplete="nickname" />
            </label>
          )}
          <label>
            Email
            <input name="email" type="email" required autoComplete="email" />
          </label>
          <label>
            Password
            <input
              name="password"
              type="password"
              minLength="8"
              maxLength="128"
              required
              autoComplete={signup ? 'new-password' : 'current-password'}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <button disabled={busy} className="primary full">
            {busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}
          </button>
          <button type="button" className="link" onClick={() => open(signup ? 'login' : 'signup')}>
            {signup ? 'Already registered? Sign in' : 'New here? Create account'}
          </button>
        </form>
      )}
    </dialog>
  )
}
export default function App() {
  const { state: s, feed, messages, status } = useLive()
  const [page, change] = useState(0)
  const [modal, open] = useState(null)
  const [session, setSession] = useState(null)
  function save(next) {
    if (next) sessionStorage.setItem('krik-token', next.token)
    else sessionStorage.removeItem('krik-token')
    setSession(next)
  }
  useEffect(() => {
    const token = sessionStorage.getItem('krik-token')
    let active = true
    if (token)
      api('/api/auth/me', null, token)
        .then((r) => {
          if (active) setSession({ token, user: r.user })
        })
        .catch(() => {
          if (active) save(null)
        })
    return () => {
      active = false
    }
  }, [])
  return (
    <>
      <header>
        <div className="wrap top">
          <Brand />
          <nav>
            {nav.map((x, i) => (
              <button
                key={x}
                aria-current={i === page ? 'page' : undefined}
                onClick={() => change(i)}
              >
                <Icon name={['home', 'card', 'cup'][i]} />
                {x}
              </button>
            ))}
          </nav>
          <button className="login" onClick={() => open('login')}>
            <Icon name="user" size={16} />
            <span>{session?.user.name || 'Sign in'}</span>
          </button>
        </div>
      </header>
      {s ? (
        <main className="wrap grid">
          <div className="left">
            <Score state={s} feed={feed} status={status} />
            {page === 0 ? (
              <Commentary feed={feed} />
            ) : page === 1 ? (
              <Scorecard s={s} />
            ) : (
              <Board s={s} uid={session?.user.id} />
            )}
          </div>
          <aside>
            <Prediction s={s} session={session} open={(v = 'login') => open(v)} />
            <Room s={s} messages={messages} session={session} open={() => open('login')} />
          </aside>
        </main>
      ) : (
        <main role="status" className="wrap loading">
          {status === 'Reconnecting'
            ? 'Waiting for the match server. Reconnecting…'
            : 'Connecting to the match…'}
        </main>
      )}
      <footer className="wrap">
        Krikbuzz Live &nbsp; · &nbsp; Simulated cricket &nbsp; · &nbsp; Five overs per side
      </footer>
      {modal && <Dialog key={modal} mode={modal} open={open} save={save} session={session} />}
    </>
  )
}
