import { DurableObject } from 'cloudflare:workers'

export class MatchRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)

    this.sql = ctx.storage.sql

    this.initializeDatabase()
  }

  initializeDatabase() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS matches (
        id TEXT PRIMARY KEY NOT NULL,
        team_a TEXT NOT NULL,
        team_b TEXT NOT NULL
      )
    `)

    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS balls (
        match_id TEXT NOT NULL REFERENCES matches(id),
        seq INTEGER NOT NULL CHECK (seq > 0),
        delivery TEXT NOT NULL,
        PRIMARY KEY (match_id, seq)
      )
    `)

    this.sql.exec(`
      INSERT INTO matches (id, team_a, team_b)
      VALUES ('demo', 'India', 'Australia')
      ON CONFLICT(id) DO NOTHING
    `)
  }

  getMatches() {
    return this.sql.exec(`
      SELECT id, team_a, team_b
      FROM matches
      ORDER BY id
    `).toArray()
  }
}