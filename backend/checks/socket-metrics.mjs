// Use a monotonic timeline anchored to epoch milliseconds. The loopback
// simulator shares this machine's clock, so no remote offset is needed.
export const now = () => performance.timeOrigin + performance.now()

export function summary(values) {
  if (!values.length) return { count: 0 }
  const sorted = [...values].sort((a, b) => a - b)
  const round = (n) => Math.round(n * 100) / 100
  return {
    count: values.length,
    mean: round(values.reduce((sum, n) => sum + n, 0) / values.length),
    p95: round(sorted[Math.ceil(0.95 * sorted.length) - 1]),
    max: round(sorted.at(-1)),
  }
}

// The room drains missed balls before its snapshot. Its embedded feed is
// history too. Only standalone balls after that snapshot are live events.
export function record(log, data, received) {
  const p = JSON.parse(data)
  if (p.type === 'snapshot') {
    log.snapshot = p
    log.ready = received
    log.snapshotBytes = Buffer.byteLength(data)
  } else if (p.type === 'ball') {
    if (!Number.isSafeInteger(p.at)) throw Error('Missing or invalid delivery timestamp')
    p.received = received
    p.replay = !log.snapshot
    p.bytes = Buffer.byteLength(data)
    log.balls.push(p)
  } else if (p.type === 'chat') {
    log.messages.push(p.message)
    log.chatLatency.push(received - p.message.at)
  }
}

export function deliveryMetrics(fans, startSeq, count) {
  const setup = [], measured = [], extra = [], slow = []
  let replayed = 0
  for (const [index, fan] of fans.entries()) {
    for (const b of fan.balls) {
      if (b.replay) {
        replayed++
        continue
      }
      const latency = b.received - b.at
      const group = startSeq == null || b.seq <= startSeq ? setup
        : b.seq <= startSeq + count ? measured : extra
      group.push(latency)
      if (latency >= 1000) {
        slow.push({
          viewer: index + 1, seq: b.seq, latency, bytes: b.bytes,
          phase: group === setup ? 'setup' : group === measured ? 'measured' : 'extra',
        })
      }
    }
  }
  return { setup: summary(setup), measured: summary(measured), extra: summary(extra), replayed, slow }
}
