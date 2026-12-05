import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDatabase(dataDir: string): DatabaseSync {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'reviewdeck.db');
  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS cards (
      id TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      scope_key TEXT NOT NULL,
      item_key TEXT NOT NULL,
      version_num INTEGER NOT NULL,
      revision TEXT NOT NULL,
      title TEXT NOT NULL,
      plain_summary TEXT,
      checklist_json TEXT NOT NULL DEFAULT '[]',
      preview_url TEXT,
      meta_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      supersedes_card_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_cards_lookup
      ON cards(project, scope_key, item_key, version_num DESC);
    CREATE INDEX IF NOT EXISTS idx_cards_status
      ON cards(status, created_at);

    CREATE TABLE IF NOT EXISTS card_media (
      id TEXT PRIMARY KEY,
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL,
      media_hash TEXT NOT NULL,
      before_media_hash TEXT,
      mime_type TEXT NOT NULL,
      label TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_card_media_card ON card_media(card_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_card_media_hash ON card_media(media_hash);
    CREATE INDEX IF NOT EXISTS idx_card_media_before_hash ON card_media(before_media_hash);

    CREATE TABLE IF NOT EXISTS batches (
      id TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      scope_key TEXT NOT NULL,
      assignee TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ready',
      approved_count INTEGER NOT NULL DEFAULT 0,
      rejected_count INTEGER NOT NULL DEFAULT 0,
      claimed_by TEXT,
      claimed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_batches_status
      ON batches(status, created_at);

    CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY,
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      card_revision TEXT NOT NULL,
      decision TEXT NOT NULL,
      reason_codes_json TEXT NOT NULL DEFAULT '[]',
      use_as_reference INTEGER NOT NULL DEFAULT 0,
      severity TEXT NOT NULL DEFAULT 'must_fix',
      comment TEXT NOT NULL DEFAULT '',
      conclusion TEXT NOT NULL DEFAULT '',
      publish_state TEXT NOT NULL DEFAULT 'staged',
      batch_id TEXT REFERENCES batches(id) ON DELETE SET NULL,
      reviewed_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_reviews_card ON reviews(card_id);
    CREATE INDEX IF NOT EXISTS idx_reviews_batch ON reviews(batch_id);
    CREATE INDEX IF NOT EXISTS idx_reviews_state ON reviews(publish_state);
  `);

  withTransaction(db, () => {
    if (db.prepare("SELECT 1 FROM pragma_table_info('batches') WHERE name = 'wait_for'").get()) return;
    db.exec(`
      ALTER TABLE batches ADD COLUMN wait_for TEXT;
      ALTER TABLE batches ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE batches ADD COLUMN question_card_id TEXT;
      ALTER TABLE batches ADD COLUMN clarification_answer TEXT;
    `);
  }, true);
  return db;
}

export function withTransaction<T>(db: DatabaseSync, fn: () => T, immediate = false): T {
  db.exec(immediate ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
