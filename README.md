# Krikbuzz Live

**A live cricket match centre for the India AI Open 2026 · Full Stack Developer – Build**

[Watch the live demo](https://krikbuzz-live.krikbuzz.workers.dev/) · [GitHub repository](https://github.com/Sahil-Sardar/krikbuzz-live) · [Architecture and data model](ARCHITECTURE.md)

Fans want to follow a match, discuss a delivery and check a prediction without refreshing or losing their place after a dropped connection. Krikbuzz Live gives every delivery a permanent sequence number. The score, commentary, prediction results and reconnect history all refer to that same event.

The public match `demo` simulates India against Australia with fictional players and five overs per side. The next game starts automatically. It uses no external sports feed. The simulator targets one delivery every 2.75 seconds, including when nobody is watching.

## Try it as an evaluator

1. Open the [match centre](https://krikbuzz-live.krikbuzz.workers.dev/) in two tabs. Compare the score, striker, bowler and commentary. Open **Scorecard** and **Leaderboard**. Watching requires no login.
2. In **Ask the match**, try “Who is bowling?”, “How many fours has A. Sen hit?” and “What is the weather tomorrow?” The first two use match data. The last should be declined. Check the delivery number shown with each answer.
3. Select **Sign in → New here? Create account**. Use a non-sensitive display name, a unique test email at `example.com` (replace the digits in `fan-729134@example.com` with your own), and a fresh disposable password of 8–128 characters. Registration signs you in. To test login, open your account, sign out and sign back in with the same details.
4. Under **Predict the over**, choose a range and press **Lock prediction** before the displayed over begins. Watch it settle, then compare your points with the leaderboard for that game. If the window closes while submitting, choose the next available over.
5. Send a friendly message in **Fan chat** and check the other tab. Briefly disconnect and reconnect the same page to see it catch up. Sign out when finished.

The demo does not verify email ownership. Names, accepted messages and leaderboard results are public and may persist. Keep personal details out of chat and questions. The project provides no shared account or public admin login. Use the isolated tests below for admin, abuse, rate-limit and multi-client checks. Please avoid load testing the public site.

## Competition requirements

| ID | Implemented behavior | Evidence and scope |
| --- | --- | --- |
| M1 | Signup, login, salted scrypt hashes, JWT verification and server-side fan/admin roles | Protected routes check the current user. Tests cover guest denial, fan denial, grants and revocation. |
| M2 | SQLite history, over and innings transitions, extras, batting and bowling rotation, chase, tie and automatic restart | Scoring and restart tests reconstruct state from saved events. |
| M3 | Native WebSocket updates, ordered missed-ball recovery and HTTP history | One controlled production run passed 50 viewers × 20 live balls. See measurements below. |
| M4 | One prediction per fan per over, locked on the first attempted delivery, including extras | Tests cover concurrent state changes, duplicate rejection, scoring, cancellations and leaderboard consistency. |
| M5 | Live chat, persistent five-attempt rolling window per 10 seconds and moderation | Isolated checks cover blocked messages, model failures and restart recovery. |
| M6 | Commentary on every delivery, validated AI wording, cached variants, factual fallback and grounded Q&A | Fresh inference is paced. Some answers use only deterministic match logic. |
| M7 | Responsive match centre, scorecard, leaderboard, loading, empty, error and reconnect states | A 375 px browser smoke check passed. Wider device and accessibility testing remains useful. |

## Technology choices

| Layer | Choice and reason |
| --- | --- |
| Browser | React and JavaScript keep the match view synchronized with events. Vite builds the site and proxies local requests. Tailwind CSS and custom CSS handle layout and responsive styling. |
| HTTP and hosting | Hono routes requests in a Cloudflare Worker. Static assets, API and sockets share one origin. |
| State | SQLite-backed Durable Objects give the match one writer and keep accounts in a separate store. Transactions couple deliveries with prediction settlement. |
| Transport | Native WebSockets push updates without polling. A sequence cursor lets the browser request a missing range. |
| Identity | A signed JWT identifies the caller. Server-side profile lookup supports immediate role changes. Salted scrypt hashes protect stored passwords. |
| AI | Cloudflare Workers AI provides constrained inference through a server binding. Local development works without a cloud account or paid API key. |

## Run locally

Use Git, **Node.js 24** (tested with 24.15.0) and npm. The commands below use Windows PowerShell. On macOS or Linux use `npm` in place of `npm.cmd`. Both package directories have lockfiles.

### 1. Install

```sh
git clone https://github.com/Sahil-Sardar/krikbuzz-live.git
cd krikbuzz-live
npm.cmd --prefix frontend ci
npm.cmd --prefix backend ci
```

For an existing checkout start in the repository root and skip cloning.

### 2. Configure local secrets once

[backend/.env.example](backend/.env.example) is a blank template. Wrangler reads `backend/.dev.vars` locally. For a new checkout this command copies the template and fills the empty `JWT_SECRET` with 32 random bytes encoded as hexadecimal. It prints no key and refuses to overwrite an existing file.

```sh
node -e "const fs=require('node:fs'); const template=fs.readFileSync('backend/.env.example','utf8'); const key=require('node:crypto').randomBytes(32).toString('hex'); fs.writeFileSync('backend/.dev.vars',template.replace('JWT_SECRET=','JWT_SECRET='+key),{flag:'wx'})"
git check-ignore -v backend/.dev.vars
```

If the file already exists, keep your current secret. Leave `ADMIN_USER_ID` commented out for normal testing. Never reuse a production key, commit local secrets or put them in client code. Local and live accounts have separate storage.

### 3. Build and start

```sh
npm.cmd --prefix frontend run build
npm.cmd --prefix backend run dev
```

Keep this terminal open. Visit [the local app](http://127.0.0.1:8787/), [health](http://127.0.0.1:8787/api/health) and [matches](http://127.0.0.1:8787/api/matches). Expect `{"status":"ok"}` and a match with ID `demo`. Check that its sequence increases.

For frontend hot reload, run `npm.cmd --prefix frontend run dev` in a second terminal and open the URL Vite reports. Its [proxy](frontend/vite.config.js) expects Wrangler on port 8787. Rebuild the frontend after edits when using Wrangler alone. If the site is missing, check that `frontend/dist` was built. If signup reports authentication unavailable, check the local key is configured and restart Wrangler. Do not reset the database.

Local [wrangler.jsonc](backend/wrangler.jsonc) omits the AI binding. Expect event text, local moderation rules and supported match answers. The [live configuration](backend/wrangler.live.jsonc) adds AI, version metadata and alarm repair. No deployment is required to evaluate the code.

## API reference

Use the same origin as the site. Send JSON for POSTs and `Authorization: Bearer <token>` for protected requests. The API body cap is 8 KiB. Successful responses default to HTTP 200 unless noted. Application errors generally use `{"error":"…"}`. The match routes accept `demo` as the match ID. The table uses shorthand for JSON field names.

| Method and path | Access | Input and successful response |
| --- | --- | --- |
| `GET /api/health` | Public | `{status:"ok"}`. This checks the HTTP handler. |
| `POST /api/auth/signup` | Public | `{name,email,password}` → 201, `{token,user}`. Name 1–80 characters after trimming, email up to 254, password 8–128. |
| `POST /api/auth/login` | Public | `{email,password}` → `{token,user}`. User fields are `id,name,email,role`. |
| `GET /api/auth/me` | Signed in | `{user}` with current role. |
| `GET /api/admin/check` | Admin | `{message}` confirming access. |
| `GET /api/matches` | Public | `{matches:[…]}` with score, sides, sequence, next prediction window and leaders. |
| `GET /api/matches/demo/balls?since=N` | Public | `{balls:[…]}` with sequence greater than N, oldest first. Omitting N requests full history. Use a recent cursor. |
| `POST /api/matches/demo/predictions` | Signed in | Send the current `next` fields `game,innings,over` plus `bucket`. Returns the window, bucket, `status:"pending"` and `points:null`. Game is optional but recommended. |
| `GET /api/matches/demo/predictions` | Signed in | `{picks:[…]}` for the caller from the current game onward. `?previous=1` also includes the previous game. Rows use `overNumber`. |
| `GET /api/matches/demo/leaderboard` | Public | `{leaderboard:[…]}` with up to 50 current-game rows containing `id,name,points,played`. |
| `POST /api/matches/demo/chat` | Signed in | `{text}` → accepted `{id,name,text,at}`. |
| `POST /api/matches/demo/ask` | Public | `{question}` → `{answer,seq}`. Unsupported questions receive a refusal. |
| `POST /api/matches/demo/simulate` | Admin | `{}` draws a delivery. Optional `kind` forces an allowed outcome. Returns the saved ball. Use isolated tests only. |
| `GET /ws?matchId=demo` | Public WebSocket | Upgrade to receive a snapshot and live events. Append `&since=N` for ordered replay before the snapshot. |

For a read-only local check in PowerShell, get the current cursor, wait for a delivery and request only the new events.

```powershell
$base = 'http://127.0.0.1:8787'
$match = (Invoke-RestMethod "$base/api/matches").matches[0]
Start-Sleep -Seconds 4
(Invoke-RestMethod "$base/api/matches/demo/balls?since=$($match.seq)").balls
```

Chat and questions accept 1–240 characters. Prediction buckets are the literal strings `0-5`, `6-10` and `11+`. A correct pick earns 10 points, a neighboring range earns 3, otherwise 0. An innings-ending partial over scores its actual runs. Unstarted later overs are cancelled for zero points.

Common failures include 400 invalid input, 401 missing or invalid authentication, 403 insufficient role, 404 unknown match, 409 duplicate account or pick, closed window or future socket cursor, 413 oversized body, 422 moderation rejection or unavailability, 426 missing WebSocket upgrade and 429 rate limiting. See [routes](backend/src/index.js) and [event formats](ARCHITECTURE.md#websocket-protocol).

## Tests and recorded results

From the repository root run the following checks. Unit tests use isolated fixtures, including temporary admin identities and simulated model errors.

```sh
npm.cmd --prefix backend test
npm.cmd --prefix frontend run lint
npm.cmd --prefix frontend run build
```

For integration testing, start the local server above **in a disposable checkout**. The test creates local accounts, predictions and messages. In a second terminal run one of these commands. Both target loopback only.

```sh
node backend/checks/live.mjs 50
node backend/checks/live.mjs 50 --stagger
```

The first opens viewers together. The second spaces starts by 215 ms. Both check 20 consecutive deliveries per viewer, signup, login, fan permissions, prediction settlement, chat and replay. Run `node --test backend/tests/admin.test.js` for the isolated admin flow. In a fresh local environment the test supplies its own throwaway credentials.

### Production observation on 27 December 2026 IST

One authorized test used a separate production driver with the diagnostic helpers, about two connections per second, and one client machine. It began the measured window after all 50 viewers had snapshots. The local commands above do not target production.

| Phase | Live receptions | Mean | P95 | Maximum |
| --- | ---: | ---: | ---: | ---: |
| Connection setup | 250 | 134.38 ms | 202.68 ms | 377.21 ms |
| 50 viewers × 20 deliveries | 1,000 | 196.03 ms | 425.74 ms | 794.63 ms |

Times estimate delivery creation to client receipt using clock offsets sampled before and after the run. The maximum including estimated clock uncertainty was about 830 ms. No live reception reached 1,000 ms. Handshakes were separate and took up to 1,629 ms.

- Deliveries 10609–10628 arrived without gaps, duplicates or reordering. The longest server interval was 2,751 ms.
- After disconnect, 10629 and 10630 replayed before the snapshot, then 10631 arrived live. All 23 checked deliveries matched saved history.
- Earlier attempts stopped during setup, once on a socket error and once on a slow delivery. Their causes remain unresolved. A successful bounded run cannot guarantee future latency or uptime.
- The final local checks passed 61 backend tests, frontend lint and build, and 1,000/1,000 measured receptions in the staggered integration test.

## AI usage log

| Tool | Role | How the output was checked |
| --- | --- | --- |
| ChatGPT | Helped interpret requirements, compare stack choices, draft code and explain design and debugging decisions. | Decisions were checked against the project requirements, implementation and tests. |
| Codex | Assisted with implementation, code review, regression tests, diagnostics, authorized Git and deployment work, and documentation. | Source diffs, automated checks and bounded live observations supplied the reported evidence. |
| Cloudflare Workers AI | Runtime Granite inference for short commentary, chat classification and selected question paraphrases. | The server checks generated phrases and labels. JavaScript computes statistics and scoring. |

In a separate 100-delivery production sample covering all nine outcomes, final commentary sources were 50 fresh AI, 50 cached AI and zero event-text fallbacks. That sample predates the final chat refinements. A later isolated Granite moderation check matched the expected labels on 47 examples. These are finite samples. The UI marks fresh and cached AI separately and leaves deterministic commentary unbadged.

## Limits and future improvements

The match uses simplified extras and dismissals. AI may repeat wording, reject legitimate chat or miss unfamiliar abuse. It can time out or exhaust quota. Unsupported questions are deliberately limited. The app targets ₹0 on Cloudflare Free. Storage grows with history and free capacity is finite. Availability through 31 January 2027 requires continued monitoring.

Useful future work includes more regional-language evaluation, broader device and accessibility checks, and testing distributed delivery at larger scales. See the [engineering trade-offs](ARCHITECTURE.md#engineering-trade-offs).
