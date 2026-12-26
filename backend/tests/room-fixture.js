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
const { MatchRoom } = await import('../src/MatchRoom.js')
hooks.deregister()

export function fixture(t, env = {}) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const storage = {
    sql: {
      exec(sql, ...args) {
        if (sql.includes('CREATE TABLE')) return db.exec(sql)
        const rows = db.prepare(sql).all(...args)
        return { toArray: () => rows.map((row) => ({ ...row })) }
      },
    },
    getAlarm: async () => 1,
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
  const restart = () => new MatchRoom({ storage, blockConcurrencyWhile: (fn) => fn() }, env)
  return { db, restart, room: restart() }
}
