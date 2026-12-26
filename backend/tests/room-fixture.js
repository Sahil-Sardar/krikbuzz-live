import { registerHooks } from 'node:module'
import { DatabaseSync } from 'node:sqlite'

// Run the real MatchRoom against a fresh SQLite database for each test.
// Only the Workers base class, alarm and synchronous storage interface are simulated.
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name !== 'cloudflare:workers') return next(name, context)
    return {
      url: 'data:text/javascript,export class DurableObject { constructor(ctx,env){this.ctx=ctx; this.env=env} }',
      shortCircuit: true,
    }
  },
})
const { MatchRoom, AuthStore, default: worker } = await import('../src/index.js')
hooks.deregister()

export { AuthStore, worker }

export function fixture(t, env = {}) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let alarm = 1
  const tasks = []
  const storage = {
    sql: {
      exec(sql, ...args) {
        if (sql.includes('CREATE TABLE')) return db.exec(sql)
        const rows = db.prepare(sql).all(...args)
        return { toArray: () => rows.map((row) => ({ ...row })) }
      },
    },
    getAlarm: async () => alarm,
    setAlarm: async (at) => { alarm = at },
    transactionSync(fn) {
      db.exec('BEGIN')
      try {
        fn()
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
  }
  const restart = () => new MatchRoom({
    storage, blockConcurrencyWhile: (fn) => fn(), waitUntil: (task) => tasks.push(task),
  }, env)
  const flush = () => Promise.all(tasks.splice(0))
  return { db, restart, room: restart(), storage, flush }
}
