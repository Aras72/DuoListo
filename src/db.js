import pg from 'pg';
const { Pool } = pg;
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false },
  max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000,
});
export async function query(text, params = []) { return pool.query(text, params); }
export async function migrate() {
  const statements = [
    `CREATE TABLE IF NOT EXISTS users (id BIGSERIAL PRIMARY KEY, telegram_id BIGINT NOT NULL UNIQUE, first_name TEXT NOT NULL, username TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS workspaces (id BIGSERIAL PRIMARY KEY, title TEXT NOT NULL DEFAULT 'فضای مشترک ما', created_by BIGINT NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS members (id BIGSERIAL PRIMARY KEY, workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL DEFAULT 'member', joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(workspace_id,user_id), UNIQUE(user_id))`,
    `CREATE TABLE IF NOT EXISTS chat_bindings (id BIGSERIAL PRIMARY KEY, workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, chat_id BIGINT NOT NULL UNIQUE, chat_type TEXT NOT NULL, linked_by BIGINT NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS invitations (id BIGSERIAL PRIMARY KEY, code TEXT NOT NULL UNIQUE, workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, created_by BIGINT NOT NULL REFERENCES users(id), purpose TEXT NOT NULL CHECK (purpose IN ('member','group')), expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS lists (id BIGSERIAL PRIMARY KEY, workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, category TEXT NOT NULL CHECK (category IN ('shopping','home','daily','notes')), title TEXT NOT NULL, archived BOOLEAN NOT NULL DEFAULT FALSE, created_by BIGINT NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_active_workspace_category ON lists(workspace_id,category) WHERE archived=FALSE`,
    `CREATE TABLE IF NOT EXISTS items (id BIGSERIAL PRIMARY KEY, list_id BIGINT NOT NULL REFERENCES lists(id) ON DELETE CASCADE, title TEXT NOT NULL, done BOOLEAN NOT NULL DEFAULT FALSE, created_by BIGINT NOT NULL REFERENCES users(id), completed_by BIGINT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
    `CREATE INDEX IF NOT EXISTS idx_items_list ON items(list_id,id)`,
    `CREATE TABLE IF NOT EXISTS list_views (id BIGSERIAL PRIMARY KEY, workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, chat_id BIGINT NOT NULL, message_id BIGINT NOT NULL, category TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(workspace_id,chat_id,category))`
  ];
  const client = await pool.connect();
  try { await client.query('BEGIN'); for (const sql of statements) await client.query(sql); await client.query('COMMIT'); }
  catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
}
export async function closeDb() { await pool.end(); }
