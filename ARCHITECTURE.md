# Krikbuzz Live architecture

[Demo](https://krikbuzz-live.krikbuzz.workers.dev/) · [Setup, endpoints and test results](README.md) · [Backend entry point](backend/src/index.js)

The core design decision is **one authoritative scorer per match**. A Durable Object is an addressable instance of a class with its own private storage. Each Worker request resolves the same named object for `demo`. That object owns the score, accepts picks, orders chat and sends events. A separate instance handles accounts.

## System map

```mermaid
flowchart TD
  Browser["React client"] -->|HTTPS| Edge["Cloudflare Worker"]
  Edge -->|Static files| Assets["Vite build"]
  Assets --> Browser
  Edge -->|API or socket upgrade| Router["Hono routes and middleware"]
  Router -->|Signup, login, profile| Auth["AuthStore named users"]
  Auth --> Users[("Account SQLite")]
  Router -->|Match RPC or fetch| Room["MatchRoom named demo"]
  Alarm["Durable Object alarm"] -->|Next delivery| Room
  Cron["Five-minute scheduled check"] -->|Repair missing alarm| Room
  Room --> MatchDB[("Room SQLite")]
  Room -->|Constrained inference| AI["Workers AI / Granite"]
  AI -->|Text or label| Room
  Room -->|Snapshot, replay and live WebSocket events| Browser
  Room -->|HTTP result| Router
  Router -->|JSON or streamed history| Browser
```

## Request and response lifecycle

1. **Page load.** The Worker serves assets built from [frontend](frontend). [main.jsx](frontend/src/main.jsx) mounts React. [App.jsx](frontend/src/App.jsx) starts `useLive()` and, if a tab has a token, calls `GET /api/auth/me`. The scoreboard can start independently of login.
2. **Routing.** The live configuration routes `/api/*` and `/ws` through Worker code first. Hono caps API request bodies at 8 KiB, sets `Cache-Control: no-store` on API responses and applies the configured 30-per-60-second limiter to authentication POSTs and Ask POSTs with separate IP-based keys. Chat has its own per-user rule.
3. **Validation and identity.** The route checks match ID, input type, cursor or authentication as applicable. `requireAuth` verifies the bearer token, then fetches the current profile by ID. `requireAdmin` checks its effective role. A missing or invalid login yields 401 and an authenticated fan on an admin route gets 403.
4. **Execution.** The Worker calls a method on the appropriate object through a stub, a reference that supports remote procedure calls (RPC). WebSocket upgrades and streamed ball history use `room.fetch`. Match commands use the trusted server profile. Private prediction queries filter by that profile's ID.
5. **Response.** Hono returns JSON, usually converting room errors to `{error}` with the associated HTTP status. The history endpoint streams one JSON object. An accepted WebSocket upgrade switches to event frames. A chat POST returns its accepted row, while its WebSocket broadcast updates the message list.
6. **Rendering.** [live.js](frontend/src/live.js) parses HTTP results and turns socket events into React state. The UI shows errors, login prompts, reconnect status and empty lists. A user action and a socket event can complete in either order. IDs and prediction keys prevent duplicate display.

## Persistent data model

Each object has a separate SQLite database. The schemas are created in [AuthStore.js](backend/src/AuthStore.js) and [MatchRoom.js](backend/src/MatchRoom.js). SQL values are passed as bound parameters. The tables below describe the actual schema, including compatibility tables.

| Owner and table | Key and fields | Meaning |
| --- | --- | --- |
| AuthStore · `users` | `id TEXT` primary key, `name`, unique `email`, `password_hash`, `role` | UUID account, normalized email and stored role constrained to fan or admin. |
| MatchRoom · `matches` | `id TEXT` primary key, `team_a`, `team_b` | Seed row for `demo`, India and Australia. |
| MatchRoom · `deliveries` | `seq INTEGER` primary key greater than zero, `delivery TEXT`, nullable `alarm_ms INTEGER` | Canonical JSON event and scheduled alarm timestamp. Sequence is room-wide. |
| MatchRoom · `balls` | Primary key `(match_id, seq)`, `delivery TEXT` | Legacy history. `match_id` references `matches.id`. Imported when the canonical table is empty. |
| MatchRoom · `picks` | Primary key `(game, innings, over_no, uid)`, `name`, `bucket`, nullable `points`, `cancelled` default 0 | One fan's selection and its settlement. |
| MatchRoom · `messages` | `id INTEGER` primary key, `name`, `body`, `sent` | Accepted text with public display name and timestamp. No account foreign key. |
| MatchRoom · `chat_limits` | `uid TEXT` primary key, `attempts TEXT` | JSON array of recent reserved attempt times in milliseconds. |
| MatchRoom · `phrases` | `kind TEXT` primary key, `content TEXT` | Up to three validated model lines per outcome. Old single-string entries are readable. |

`picks.uid` and `chat_limits.uid` logically reference `users.id` across object boundaries. SQLite cannot enforce those links across these databases. The match room supplies the scope for its canonical history. Games, innings and overs are fields within events and picks. The leaderboard is a query result, with an in-memory copy for broadcasts.

### Event and state models

- **Delivery** carries `type`, `matchId`, `seq`, `game`, `innings`, `over`, `ball`, `at`, `kind`, `legal`, `wicket`, `batter`, `bowler`, `runs`, `total`, `wickets`, `overs`, `runRate`, `overRuns`, `settled`, commentary and source. Settled balls include bucket awards and may cancel later overs. Older deliveries can lack a bowler. A later AI result can revise commentary on the same sequence.
- **Score state** holds two innings objects. Each tracks team totals, legal balls, extras, over runs, striker and partner indices, and eleven player records with runs, balls, fours, sixes and dismissal status. The snapshot adds a derived bowler, next prediction window, leaderboard, sequence and AI-binding indicator.
- **Recovery** reads the latest 120 deliveries on construction, keeps the newest game and scores it again in ascending sequence. Each side gets at most 30 legal deliveries and consecutive extras are disallowed. This bound would need revisiting if those rules changed. Older rows remain available for history. Startup also restores the newest 40 accepted messages, cached phrases and current rankings. Pending promises and active sockets are transient.

## Authentication and authorization

[auth.js](backend/src/auth.js) trims names, normalizes email and validates inputs. Signup creates a random UUID, stores a unique email and defaults to `fan`. The client cannot choose a role. [password.js](backend/src/utils/password.js) generates a 16-byte salt and derives a 32-byte scrypt hash with `N=16384, r=8, p=5`. The version, salt and derived bytes are encoded together. Login uses a timing-safe comparison and performs work even for unknown emails.

Successful signup or login signs an HS256 JWT containing `sub`, `role`, `iat` and `exp` with a 24-hour lifetime. The browser stores it in tab-scoped `sessionStorage`. Signing out removes the local token. There is no server-side token revocation list.

[Middleware](backend/src/middleware/authMiddleware.js) verifies the signature and expiry, then calls `getUserById`. `profile` grants the configured `ADMIN_USER_ID` admin privileges or uses the stored role. Existing JWT role claims cannot override the current profile. No automatic first-user grant exists. The isolated [admin test](backend/tests/admin.test.js) exercises both granting and withdrawing privileges.

## Simulation and scoring

[cricket.js](backend/src/cricket.js) separates weighted random selection in `draw` from deterministic state updates in `score`.

1. `ensureRunning` schedules an alarm if one is missing. On a normal alarm, the room targets the next start 2,750 ms later. The live cron checks every five minutes for a missing alarm. No connected viewer is required.
2. `alarm` compares its scheduled timestamp with the latest committed `alarm_ms`. A retried alarm must not score the same event again. On delivery failure the room can schedule a quick 150 ms recovery. This is a target cadence subject to scheduling and capacity.
3. `deliver` clones the score, calculates `seq + 1` and selects initial commentary. In one synchronous storage transaction it settles any closing over and inserts the delivery. Only after success does it advance the in-memory score, cursor and feed. This prevents a failed insert from publishing phantom points.
4. The room refreshes rankings at settlement, serializes the live packet once and calls `send` for each peer. No per-viewer SQL query or awaited inference occurs inside the loop. An unsuccessful send removes that peer. AI enrichment can finish later.

`0`, `1`, `2`, `3`, `4` and `6` are legal scoring outcomes. `W` is a legal wicket for zero runs. `Wd` and `Nb` add one extra each without consuming a legal ball or crediting the batter. Odd batter runs swap ends. Six legal deliveries complete an over and swap ends again. Bowling rotates through the fielding squad in reverse order, indexed by completed overs.

Ten wickets, 30 legal balls or a successful chase end the innings as applicable. The chase target is the first total plus one. Equal final totals produce a tie. The next delivery after a result starts a new game with fresh score state. The public match ID and sequence history survive the change.

## WebSocket protocol

A new viewer connects to `/ws?matchId=demo`. A reconnect adds `&since=N` where N is the last contiguous sequence received. A future cursor returns 409. The cursor must be a non-negative safe integer.

| Frame | When sent | Client action |
| --- | --- | --- |
| `ball` without live state | Catch-up before snapshot | Verify order and advance the cursor. These events are historical. |
| `snapshot` | After catch-up or immediately on first join | Replace state, current-game feed and recent messages. Reset reconnect delay. |
| `ball` with `state` | New committed delivery | Apply state, append to the feed or start the next game, retain settlement data. |
| `commentary` | Validated background result | Update the matching sequence without adding a ball. |
| `chat` | Accepted and saved message | Append only a newer message ID and retain the latest 40. |

The server drains ascending batches of up to 256 from SQLite, continuing if new balls arrive while replay is running. There is no asynchronous gap between the last cursor check, snapshot send and adding the socket to the live set. HTTP `/balls` instead fixes its upper sequence when the request starts and streams pages of 256 inside one response.

For example, reconnecting from 10628 returned 10629 and 10630, a snapshot at 10630, then live 10631. The browser ignores duplicates, reconnects on a sequence gap and ignores callbacks from replaced sockets. Retry delay grows from 500 ms to 6 seconds. A 12.5-second watchdog runs for visible pages. The cursor lives in memory. A full reload starts with a fresh snapshot.

## Prediction settlement

`nextPick` exposes one target. At the start of an innings it can be over one. After any attempted ball it advances to the following over, innings or game. A wide or no-ball as the first attempt locks that over too. The room validates the submitted target and bucket again. The unique key plus `ON CONFLICT DO NOTHING` rejects a second pick even across tabs.

| Actual runs | Pick 0–5 | Pick 6–10 | Pick 11+ |
| --- | ---: | ---: | ---: |
| 0–5 | 10 | 3 | 0 |
| 6–10 | 3 | 10 | 3 |
| 11+ | 0 | 3 | 10 |

`#settleOver` updates only rows with `points IS NULL`. A started partial over uses actual runs including extras. An unstarted later over in that innings is cancelled with zero points and excluded from played counts. Rankings sum non-cancelled scores in the current game, ordering by points descending, fewer played and then ID.

All viewers receive generic bucket awards. `liveResult` applies those server results to the signed-in fan's own rows. The client fetches private history on session or connection changes and explicit refreshes. `BroadcastChannel` sends only a change notice to other tabs. No public packet includes a fan's selected bucket.

## Moderation and match intelligence

The production binding uses `@cf/ibm-granite/granite-4.0-h-micro`. [model.js](backend/src/model.js) bounds the wait to 4.2 seconds and handles decoded or serialized responses. A timeout ends the caller's wait without guaranteeing cancellation of the underlying inference.

- **Chat.** Validate 1–240 characters and reject malformed or invisible content. Before any asynchronous inference, `#reserveChat` drops timestamps outside the trailing ten seconds, rejects the sixth attempt with 429 or persists the reservation. A moderation rejection consumes a slot. Restarting does not clear the window. [Local rules](backend/src/moderation.js) check normalized English, Hindi and Hinglish abuse. Remaining production messages require a structured `SAFE` verdict. A block or failed inference returns 422 before insertion or broadcast. The original accepted text is rendered as React text. Local configuration runs only the rules.
- **Commentary.** [commentary.js](backend/src/commentary.js) defines three wording families for each outcome. The model receives a fact and a constrained output pattern. Validation checks length, characters and compatibility with the event. The server attaches the recorded player names. `data` marks deterministic text, `cached` a reused AI line and `ai` a fresh result. `waitUntil` lets later accepted text update the stored event and connected viewers. Invalid output leaves the existing line intact.
- **Questions.** [analysis.js](backend/src/analysis.js) resolves known players and teams, identifies the statistic and reads a score snapshot or relevant current-game events. Common questions follow deterministic branches. Selected paraphrases can use a structured intent label. Incompatible labels are refused. A missing label can still use the bounded deterministic interpretation. The model never supplies a numeric answer. The response includes the sequence at which the question was taken.

## Deployment and free-tier operation

[Wrangler live configuration](backend/wrangler.live.jsonc) serves `frontend/dist` through `krikbuzz-live` on `workers.dev` with `nodejs_compat`. Migration `v1` creates SQLite-backed `MatchRoom` and `v2` adds `AuthStore`. Bindings are `MATCH_ROOM`, `AUTH_STORE`, `REQUEST_LIMIT`, `AI` and `WORKER_VERSION`. Signing and admin configuration stay in Worker secrets. The live history response exposes `X-Match-Room-Version` to verify the serving object during rollout. The [local config](backend/wrangler.jsonc) omits live AI, version metadata and the cron.

At 2.75 seconds per delivery, a continuous day projects about 31,418 new rows. One insert and one alarm scheduling operation per delivery would cost roughly 62,836 row writes. Refreshing commentary on about half the deliveries would add roughly 15,709 updates. This **78,545-write illustration** excludes extra cache fills, retries, indexes, prediction settlement, chat, users and other activity. It is not a billing measurement. Cloudflare documents a Free allowance of 100,000 rows written per day and counts each `setAlarm()` as a write. See [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).

The alarm marker shares the event row. Cached lines ship with the original insert. Warm AI refreshes are spaced by at least 5.4 seconds with viewers. Cold misses can trigger additional calls. The room coalesces pending work by outcome and backs off after failures for 15 seconds, one minute and then ten minutes. Warm caches avoid regular refreshes while idle. New private prediction requests are avoided on each over. Retained history grows, so monitor storage, SQL usage, request counts, duration and AI usage separately.

## Engineering trade-offs

A single writer makes ordering, transactions and replay understandable. It also concentrates every socket, prediction and chat operation in one room. Sending full score state simplifies recovery but costs bandwidth. Local scrypt work is synchronous in the account object. Many simultaneous logins can queue. AI constraints sacrifice vocabulary for factual accuracy. A private browser token is still accessible to scripts running on the same origin.

The production benchmark measured server event time to client receipt with clock correction. Cloudflare [runtime clocks advance after I/O](https://developers.cloudflare.com/workers/runtime-apis/performance/), so timing a synchronous send loop inside the Worker cannot establish its CPU cost. Separate setup, live and replay measurements prevent historical timestamps from being interpreted as network delay.

### What would break first at 100,000 fans?

The likely first bottleneck for spectators is one room accepting connections and sending one copy of each update to every peer. At roughly 2.4 KB per observed live ball, 100,000 viewers imply about 240 MB of outgoing application data per delivery before transport overhead. Larger leaderboards increase this estimate. A synchronized reconnect would also compete with scoring for CPU, memory and history reads. Cloudflare documents a [soft limit of 1,000 requests per second per object](https://developers.cloudflare.com/durable-objects/platform/limits/). Connection count and request rate are different quantities.

A possible redesign, **not implemented or costed for the free tier**, would proceed in stages.

1. Keep one authoritative sequence allocator and scorer. Publish each committed event once to a set of regional relay objects.
2. Partition sockets across relays. Cache snapshots, push smaller deltas, bound buffers for slow clients and fetch gaps from the ordered log.
3. Stagger reconnects with randomized delays. Measure relay lag, queue depth, missing sequences and tail latency under realistic load.
4. Partition chat and accounts independently. Preserve per-user limits and unique prediction keys. Aggregate ranking updates in batches with a visible freshness indicator.
5. Plan storage tiers for old events with indexed retrieval and test full replay before moving data. Re-evaluate cost, quotas and consistency before making capacity claims.
