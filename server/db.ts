import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Pool as PgPoolType, PoolClient } from 'pg';

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const UPLOAD_DIR = path.resolve(DATA_DIR, 'uploads');

const POSTGRES_CONN =
  process.env.POSTGRES_URL?.trim() ||
  process.env.DATABASE_URL?.trim() ||
  process.env.POSTGRES_PRISMA_URL?.trim() ||
  '';

export const isPostgres = Boolean(POSTGRES_CONN);
export const isServerless = Boolean(process.env.VERCEL);

export interface DbClient {
  queryAll<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  execute(sql: string, params?: unknown[]): Promise<{ changes: number }>;
}

function toPgSql(sql: string): string {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

type BetterSqliteDb = import('better-sqlite3').Database;

let sqliteInstance: BetterSqliteDb | null = null;
let pgPool: PgPoolType | null = null;
let initPromise: Promise<void> | null = null;
let cachedSigningSecret: string | null = null;

async function getSqlite(): Promise<BetterSqliteDb> {
  if (sqliteInstance) return sqliteInstance;
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(UPLOAD_DIR)) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  }
  const { default: Database } = await import('better-sqlite3');
  const dbPath = path.resolve(DATA_DIR, 'smartmail.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  sqliteInstance = db;
  return db;
}

async function getPgPool(): Promise<PgPoolType> {
  if (pgPool) return pgPool;
  const { Pool } = await import('pg');
  pgPool = new Pool({
    connectionString: POSTGRES_CONN,
    ssl:
      POSTGRES_CONN.includes('localhost') || POSTGRES_CONN.includes('127.0.0.1')
        ? false
        : { rejectUnauthorized: false },
    max: 5,
  });
  return pgPool;
}

async function ensureSchema(): Promise<void> {
  if (isPostgres) {
    const pool = await getPgPool();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_settings (
        owner_uid TEXT PRIMARY KEY,
        owner_email TEXT NOT NULL,
        default_sender_name TEXT NOT NULL DEFAULT '',
        default_signature TEXT NOT NULL DEFAULT '',
        tracking_opens_enabled INTEGER NOT NULL DEFAULT 1,
        tracking_clicks_enabled INTEGER NOT NULL DEFAULT 1,
        include_unsubscribe_link INTEGER NOT NULL DEFAULT 1,
        timezone TEXT NOT NULL DEFAULT 'UTC',
        tracking_base_url TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );

      ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS tracking_base_url TEXT NOT NULL DEFAULT '';

      CREATE TABLE IF NOT EXISTS campaigns (
        id TEXT PRIMARY KEY,
        owner_uid TEXT NOT NULL,
        owner_email TEXT NOT NULL,
        name TEXT NOT NULL,
        sender_name TEXT NOT NULL DEFAULT '',
        reply_to_email TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL,
        body_html TEXT NOT NULL,
        signature_html TEXT NOT NULL DEFAULT '',
        track_opens INTEGER NOT NULL DEFAULT 1,
        track_clicks INTEGER NOT NULL DEFAULT 1,
        include_unsubscribe INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'draft',
        scheduled_at TEXT,
        timezone TEXT NOT NULL DEFAULT 'UTC',
        followup_enabled INTEGER NOT NULL DEFAULT 0,
        followup_delay_days INTEGER NOT NULL DEFAULT 3,
        followup_subject TEXT NOT NULL DEFAULT '',
        followup_body_html TEXT NOT NULL DEFAULT '',
        followup_status TEXT NOT NULL DEFAULT 'none',
        followup_scheduled_at TEXT,
        total_recipients INTEGER NOT NULL DEFAULT 0,
        sent_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        sent_at TEXT
      );

      CREATE TABLE IF NOT EXISTS recipients (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        tracking_id TEXT UNIQUE NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        gmail_message_id TEXT,
        gmail_thread_id TEXT,
        error_message TEXT,
        sent_at TEXT,
        open_count INTEGER NOT NULL DEFAULT 0,
        first_opened_at TEXT,
        last_opened_at TEXT,
        click_count INTEGER NOT NULL DEFAULT 0,
        last_clicked_at TEXT,
        followup_sent INTEGER NOT NULL DEFAULT 0,
        followup_sent_at TEXT,
        followup_error TEXT
      );

      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        campaign_id TEXT REFERENCES campaigns(id) ON DELETE CASCADE,
        owner_uid TEXT NOT NULL,
        original_name TEXT NOT NULL,
        stored_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        file_data_b64 TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      ALTER TABLE attachments ADD COLUMN IF NOT EXISTS file_data_b64 TEXT NOT NULL DEFAULT '';

      CREATE TABLE IF NOT EXISTS tracking_events (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        recipient_id TEXT NOT NULL REFERENCES recipients(id) ON DELETE CASCADE,
        tracking_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        target_url TEXT,
        user_agent TEXT,
        ip_hash TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS unsubscribes (
        id TEXT PRIMARY KEY,
        owner_uid TEXT NOT NULL,
        email TEXT NOT NULL,
        campaign_id TEXT,
        reason TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(owner_uid, email)
      );

      CREATE INDEX IF NOT EXISTS idx_campaigns_owner ON campaigns(owner_uid, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_recipients_campaign ON recipients(campaign_id);
      CREATE INDEX IF NOT EXISTS idx_recipients_tracking ON recipients(tracking_id);
      CREATE INDEX IF NOT EXISTS idx_events_campaign ON tracking_events(campaign_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_unsubscribes_owner_email ON unsubscribes(owner_uid, email);
    `);
  } else {
    const db = await getSqlite();
    db.exec(`
      CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_settings (
        owner_uid TEXT PRIMARY KEY,
        owner_email TEXT NOT NULL,
        default_sender_name TEXT NOT NULL DEFAULT '',
        default_signature TEXT NOT NULL DEFAULT '',
        tracking_opens_enabled INTEGER NOT NULL DEFAULT 1,
        tracking_clicks_enabled INTEGER NOT NULL DEFAULT 1,
        include_unsubscribe_link INTEGER NOT NULL DEFAULT 1,
        timezone TEXT NOT NULL DEFAULT 'UTC',
        tracking_base_url TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS campaigns (
        id TEXT PRIMARY KEY,
        owner_uid TEXT NOT NULL,
        owner_email TEXT NOT NULL,
        name TEXT NOT NULL,
        sender_name TEXT NOT NULL DEFAULT '',
        reply_to_email TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL,
        body_html TEXT NOT NULL,
        signature_html TEXT NOT NULL DEFAULT '',
        track_opens INTEGER NOT NULL DEFAULT 1,
        track_clicks INTEGER NOT NULL DEFAULT 1,
        include_unsubscribe INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'draft',
        scheduled_at TEXT,
        timezone TEXT NOT NULL DEFAULT 'UTC',
        followup_enabled INTEGER NOT NULL DEFAULT 0,
        followup_delay_days INTEGER NOT NULL DEFAULT 3,
        followup_subject TEXT NOT NULL DEFAULT '',
        followup_body_html TEXT NOT NULL DEFAULT '',
        followup_status TEXT NOT NULL DEFAULT 'none',
        followup_scheduled_at TEXT,
        total_recipients INTEGER NOT NULL DEFAULT 0,
        sent_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        sent_at TEXT
      );

      CREATE TABLE IF NOT EXISTS recipients (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        tracking_id TEXT UNIQUE NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        gmail_message_id TEXT,
        gmail_thread_id TEXT,
        error_message TEXT,
        sent_at TEXT,
        open_count INTEGER NOT NULL DEFAULT 0,
        first_opened_at TEXT,
        last_opened_at TEXT,
        click_count INTEGER NOT NULL DEFAULT 0,
        last_clicked_at TEXT,
        followup_sent INTEGER NOT NULL DEFAULT 0,
        followup_sent_at TEXT,
        followup_error TEXT
      );

      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        campaign_id TEXT REFERENCES campaigns(id) ON DELETE CASCADE,
        owner_uid TEXT NOT NULL,
        original_name TEXT NOT NULL,
        stored_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        file_data_b64 TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tracking_events (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        recipient_id TEXT NOT NULL REFERENCES recipients(id) ON DELETE CASCADE,
        tracking_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        target_url TEXT,
        user_agent TEXT,
        ip_hash TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS unsubscribes (
        id TEXT PRIMARY KEY,
        owner_uid TEXT NOT NULL,
        email TEXT NOT NULL,
        campaign_id TEXT,
        reason TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(owner_uid, email)
      );

      CREATE INDEX IF NOT EXISTS idx_campaigns_owner ON campaigns(owner_uid, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_recipients_campaign ON recipients(campaign_id);
      CREATE INDEX IF NOT EXISTS idx_recipients_tracking ON recipients(tracking_id);
      CREATE INDEX IF NOT EXISTS idx_events_campaign ON tracking_events(campaign_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_unsubscribes_owner_email ON unsubscribes(owner_uid, email);
    `);

    const userSettingsCols = db.prepare(`PRAGMA table_info(user_settings)`).all() as Array<{
      name: string;
    }>;
    if (!userSettingsCols.some((c) => c.name === 'tracking_base_url')) {
      db.exec(`ALTER TABLE user_settings ADD COLUMN tracking_base_url TEXT NOT NULL DEFAULT ''`);
    }

    const attachmentCols = db.prepare(`PRAGMA table_info(attachments)`).all() as Array<{
      name: string;
    }>;
    if (!attachmentCols.some((c) => c.name === 'file_data_b64')) {
      db.exec(`ALTER TABLE attachments ADD COLUMN file_data_b64 TEXT NOT NULL DEFAULT ''`);
    }
  }
}

export async function initDb(): Promise<void> {
  if (!initPromise) {
    initPromise = ensureSchema().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  await initPromise;
}

function makePgClientWrapper(client: PgPoolType | PoolClient): DbClient {
  return {
    async queryAll<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
      const res = await client.query(toPgSql(sql), params);
      return res.rows as T[];
    },
    async queryOne<T = Record<string, unknown>>(
      sql: string,
      params: unknown[] = []
    ): Promise<T | undefined> {
      const res = await client.query(toPgSql(sql), params);
      return res.rows[0] as T | undefined;
    },
    async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
      const res = await client.query(toPgSql(sql), params);
      return { changes: res.rowCount || 0 };
    },
  };
}

function makeSqliteClientWrapper(db: BetterSqliteDb): DbClient {
  return {
    async queryAll<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
      return db.prepare(sql).all(...params) as T[];
    },
    async queryOne<T = Record<string, unknown>>(
      sql: string,
      params: unknown[] = []
    ): Promise<T | undefined> {
      return db.prepare(sql).get(...params) as T | undefined;
    },
    async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
      const info = db.prepare(sql).run(...params);
      return { changes: info.changes };
    },
  };
}

export async function queryAll<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<T[]> {
  await initDb();
  if (isPostgres) {
    return makePgClientWrapper(await getPgPool()).queryAll<T>(sql, params);
  }
  return makeSqliteClientWrapper(await getSqlite()).queryAll<T>(sql, params);
}

export async function queryOne<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<T | undefined> {
  await initDb();
  if (isPostgres) {
    return makePgClientWrapper(await getPgPool()).queryOne<T>(sql, params);
  }
  return makeSqliteClientWrapper(await getSqlite()).queryOne<T>(sql, params);
}

export async function execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
  await initDb();
  if (isPostgres) {
    return makePgClientWrapper(await getPgPool()).execute(sql, params);
  }
  return makeSqliteClientWrapper(await getSqlite()).execute(sql, params);
}

export async function withTransaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
  await initDb();
  if (isPostgres) {
    const pool = await getPgPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(makePgClientWrapper(client));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } else {
    const db = await getSqlite();
    const wrapper = makeSqliteClientWrapper(db);
    db.exec('BEGIN');
    try {
      const result = await fn(wrapper);
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

export async function getSigningSecret(): Promise<string> {
  if (cachedSigningSecret) return cachedSigningSecret;
  if (process.env.TRACKING_SIGNING_SECRET && process.env.TRACKING_SIGNING_SECRET.length >= 16) {
    cachedSigningSecret = process.env.TRACKING_SIGNING_SECRET;
    return cachedSigningSecret;
  }
  const existing = await queryOne<{ value: string }>(
    'SELECT value FROM app_meta WHERE key = ?',
    ['tracking_hmac_secret']
  );
  if (existing?.value) {
    cachedSigningSecret = existing.value;
    return cachedSigningSecret;
  }
  const generated = crypto.randomBytes(32).toString('hex');
  await execute(
    'INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING',
    ['tracking_hmac_secret', generated]
  );
  const stored = await queryOne<{ value: string }>(
    'SELECT value FROM app_meta WHERE key = ?',
    ['tracking_hmac_secret']
  );
  cachedSigningSecret = stored?.value || generated;
  return cachedSigningSecret;
}

export async function signTrackingRedirect(trackingId: string, targetUrl: string): Promise<string> {
  const secret = await getSigningSecret();
  return crypto
    .createHmac('sha256', secret)
    .update(`${trackingId}|${targetUrl}`)
    .digest('hex')
    .slice(0, 32);
}

export async function verifyTrackingRedirect(
  trackingId: string,
  targetUrl: string,
  signature: string
): Promise<boolean> {
  if (!signature || typeof signature !== 'string') return false;
  const expected = await signTrackingRedirect(trackingId, targetUrl);
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function hashIp(ip: string | undefined): Promise<string> {
  if (!ip) return '';
  const secret = await getSigningSecret();
  return crypto.createHmac('sha256', secret).update(ip).digest('hex').slice(0, 16);
}
