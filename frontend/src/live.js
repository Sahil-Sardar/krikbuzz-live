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
    let dead = false,
      ws,
      retry,
      watchdog,
      cursor = null,
      connection = 0,
      delay = 500
    function check() {
      clearTimeout(watchdog)
      watchdog = setTimeout(() => ws?.close(), 12500)
    }
    function connect() {
      if (dead) return
      const url = new URL('/ws?matchId=demo', location.href)
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
      if (cursor != null) url.searchParams.set('since', String(cursor))
      ws = new WebSocket(url)
      check()
      ws.onmessage = (e) => {
        if (dead) return
        check()
        const p = JSON.parse(e.data)
        if (p.type === 'snapshot') {
          cursor = p.state.seq
          delay = 500
          set({ ...p, status: 'Live', connection: ++connection })
        } else if (p.type === 'ball') {
          if (cursor != null && p.seq <= cursor) return
          if (cursor != null && p.seq !== cursor + 1) {
            ws.close()
            return
          }
          cursor = p.seq
          if (!p.state) return // Replay ends with a fresh snapshot.
          const { state, ...event } = p
          set((v) => ({
            ...v,
            state,
            feed: v.state?.game === p.game ? [...v.feed, event] : [event],
          }))
        } else if (p.type === 'chat') {
          set((v) => ({ ...v, messages: [...v.messages.slice(-39), p.message] }))
        } else if (p.type === 'commentary') {
          set((v) => ({
            ...v,
            feed: v.feed.map((b) =>
              b.seq === p.seq ? { ...b, source: 'ai', commentary: p.commentary } : b,
            ),
          }))
        }
      }
      ws.onclose = async () => {
        clearTimeout(watchdog)
        if (dead) return
        // A recreated local database may be behind the last in-memory cursor.
        if (cursor != null && delay >= 2000) {
          try {
            const { matches } = await api('/api/matches')
            if (matches[0].seq < cursor) cursor = null
          } catch {
            /* retry when the server returns */
          }
          if (dead) return
        }
        set((v) => ({ ...v, status: 'Reconnecting' }))
        retry = setTimeout(connect, delay)
        delay = Math.min(6000, delay * 2)
      }
    }
    connect()
    return () => {
      dead = true
      clearTimeout(retry)
      clearTimeout(watchdog)
      ws?.close()
    }
  }, [])
  return view
}
