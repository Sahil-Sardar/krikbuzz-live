import { DurableObject } from 'cloudflare:workers'
import {
  hashPassword,
  verifyPassword
} from './utils/password.js'

export class AuthStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)

    this.sql = ctx.storage.sql

    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'fan'
          CHECK (role IN ('fan', 'admin'))
      )
    `)
  }

  signup(name, email, password) {
    const rows = this.sql.exec(`
      INSERT INTO users (id, name, email, password_hash)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(email) DO NOTHING
      RETURNING id, name, email, role
    `,
      crypto.randomUUID(),
      name,
      email,
      hashPassword(password)
    ).toArray()

    return rows[0] ?? null
  }

  login(email, password) {
    const [row] = this.sql.exec(
      'SELECT * FROM users WHERE email = ?',
      email
    ).toArray()

    if (!row) {
      hashPassword(password)
      return null
    }

    if (!verifyPassword(password, row.password_hash)) {
      return null
    }

    const { id, name, role } = row

    return { id, name, email, role }
  }
}