import { useState, useEffect } from 'react'
export const match = '/api/matches/demo'
export async function api(path, body, token) {
  const r = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await r.json()
  if (!r.ok) throw Error(data.error || 'Please try again.')
  return data
}
export function useLive() {
  const [view, set] = useState({ state: null, feed: [], messages: [], status: 'Connecting' })
  useEffect(() => {
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
    let dead = false,
      ws,
      retry,
      watchdog,
      cursor = null,
      connection = 0,
      delay = 500
    function check() {
      clearTimeout(watchdog)
      // Timers can resume before queued socket events when a tab wakes up.
      if (!document.hidden && ws) watchdog = setTimeout(disconnect, 12500)
    }
    function disconnect() {
      clearTimeout(watchdog)
      clearTimeout(retry)
      const old = ws
      ws = null
      old?.close()
      if (dead) return
      set((v) => ({ ...v, status: 'Reconnecting' }))
      if (!local && !navigator.onLine) return
      // Probe once after repeated handshake failures, without delaying retries.
      if (cursor != null && delay === 2000) {
        const expected = cursor
        api('/api/matches')
          .then(({ matches }) => {
            if (!dead && !ws && cursor === expected && matches[0].seq < expected) cursor = null
          })
          .catch(() => { /* The socket retry remains scheduled. */ })
      }
      retry = setTimeout(connect, delay)
      delay = Math.min(6000, delay * 2)
    }
    function online() {
      if (!ws) {
        clearTimeout(retry)
        connect()
      }
    }
    function connect() {
      if (dead || ws) return
      if (!local && !navigator.onLine) return disconnect()
      const url = new URL('/ws?matchId=demo', location.href)
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
      if (cursor != null) url.searchParams.set('since', String(cursor))
      const socket = new WebSocket(url)
      ws = socket
      check()
      socket.onmessage = (e) => {
        if (dead || socket !== ws) return
        check()
        let p
        try {
          p = JSON.parse(e.data)
        } catch {
          return disconnect()
        }
        if (p.type === 'snapshot') {
          cursor = p.state.seq
          delay = 500
          const generation = ++connection
          set((v) => ({
            ...p, status: 'Live', connection: generation,
            settlements: [
              ...(v.settlements || []).filter((b) => b.game === p.state.game - 1),
              ...p.feed.filter((b) => b.settled),
            ],
          }))
        } else if (p.type === 'ball') {
          if (cursor != null && p.seq <= cursor) return
          if (cursor != null && p.seq !== cursor + 1) {
            disconnect()
            return
          }
          cursor = p.seq
          if (!p.state) return // Replay ends with a fresh snapshot.
          const { state, ...event } = p
          set((v) => ({
            ...v,
            state,
            feed: v.state?.game === p.game ? [...v.feed, event] : [event],
            // Keep awards for the previous game when the commentary feed rolls over.
            settlements: p.settled
              ? [...v.settlements.filter((b) => b.game >= p.game - 1), event]
              : v.settlements,
          }))
        } else if (p.type === 'chat') {
          set((v) => {
            if (p.message.id <= (v.messages.at(-1)?.id ?? 0)) return v
            return { ...v, messages: [...v.messages.slice(-39), p.message] }
          })
        } else if (p.type === 'commentary') {
          set((v) => ({
            ...v,
            feed: v.feed.map((b) =>
              b.seq === p.seq ? { ...b, source: p.source || 'ai', commentary: p.commentary } : b,
            ),
          }))
        }
      }
      socket.onclose = () => {
        if (socket === ws) disconnect()
      }
    }
    document.addEventListener('visibilitychange', check)
    window.addEventListener('online', online)
    // React Strict Mode immediately cleans up its first development effect.
    retry = setTimeout(connect, 0)
    return () => {
      dead = true
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('online', online)
      disconnect()
    }
  }, [])
  return view
}
