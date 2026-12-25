import { DurableObject } from 'cloudflare:workers'
import { hashPassword, verifyPassword } from './utils/password.js'

export class AuthStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec(`CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'fan' CHECK(role IN ('fan','admin'))
    )`)
  }
  // Only a deployer-controlled ID can grant additional access. A public email is not proof.
  profile(row) {
    if (!row) return null
    const { id, name, email, role } = row
    return { id, name, email, role: this.env.ADMIN_USER_ID === id ? 'admin' : role }
  }
  signup(name, email, password) {
    const [row] = this.sql
      .exec(
        `INSERT INTO users(id,name,email,password_hash)
      VALUES (?,?,?,?) ON CONFLICT(email) DO NOTHING RETURNING id,name,email,role`,
        crypto.randomUUID(),
        name,
        email,
        hashPassword(password),
      )
      .toArray()
    return this.profile(row)
  }
  login(email, password) {
    const [row] = this.sql.exec('SELECT * FROM users WHERE email=?', email).toArray()
    if (!row) {
      hashPassword(password)
      return null
    }
    return verifyPassword(password, row.password_hash) ? this.profile(row) : null
  }
  getUserById(id) {
    return this.profile(
      this.sql.exec('SELECT id,name,email,role FROM users WHERE id=?', id).toArray()[0],
    )
  }
}
