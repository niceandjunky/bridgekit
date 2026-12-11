// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export function migrateTriggerTtlDeduplication(
  db: Database.Database,
): void {
  const foreignKeysEnabled = db.pragma(
    'foreign_keys',
    { simple: true },
  ) as number;
  if (foreignKeysEnabled) {
    db.pragma('foreign_keys = OFF');
  }
  db.pragma('legacy_alter_table = ON');

  try {
    db.transaction(() => {
      db.exec(
        'ALTER TABLE triggers RENAME TO triggers_ttl_dedup_legacy',
      );
      db.exec(`
        CREATE TABLE triggers (
          id TEXT PRIMARY KEY,
          source_system TEXT NOT NULL,
          event_type TEXT NOT NULL,
          source_id TEXT NOT NULL,
          raw_payload JSON NOT NULL,
          idempotency_key TEXT UNIQUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          status TEXT DEFAULT 'pending',
          processing_started_at TIMESTAMP,
          processing_attempts INTEGER NOT NULL DEFAULT 0,
          processing_error TEXT
        )
      `);
      db.exec(`
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload,
          idempotency_key, created_at, status, processing_started_at,
          processing_attempts, processing_error
        )
        SELECT
          id, source_system, event_type, source_id, raw_payload,
          idempotency_key, created_at, status, processing_started_at,
          processing_attempts, processing_error
        FROM triggers_ttl_dedup_legacy
      `);
      db.exec('DROP TABLE triggers_ttl_dedup_legacy');
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_triggers_source_created
          ON triggers(source_system, created_at)
      `);
      db.exec(
        'CREATE INDEX IF NOT EXISTS idx_triggers_status ON triggers(status)',
      );
    })();
  } finally {
    db.pragma('legacy_alter_table = OFF');
    if (foreignKeysEnabled) {
      db.pragma('foreign_keys = ON');
    }
  }
}
