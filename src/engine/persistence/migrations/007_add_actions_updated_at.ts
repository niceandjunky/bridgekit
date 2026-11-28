// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export function migrateActionsUpdatedAt(db: Database.Database): void {
  const columns = db.prepare('PRAGMA table_info(actions)').all() as Array<{
    name: string;
  }>;

  if (!columns.some((column) => column.name === 'updated_at')) {
    db.exec('ALTER TABLE actions ADD COLUMN updated_at TIMESTAMP');
    db.exec('UPDATE actions SET updated_at = created_at WHERE updated_at IS NULL');
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_actions_status_updated_at
      ON actions(status, updated_at)
  `);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS actions_set_updated_at_after_insert
    AFTER INSERT ON actions
    WHEN NEW.updated_at IS NULL
    BEGIN
      UPDATE actions
      SET updated_at = CURRENT_TIMESTAMP
      WHERE id = NEW.id;
    END
  `);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS actions_set_updated_at_after_status_update
    AFTER UPDATE OF status ON actions
    WHEN NEW.updated_at IS OLD.updated_at
    BEGIN
      UPDATE actions
      SET updated_at = CURRENT_TIMESTAMP
      WHERE id = NEW.id;
    END
  `);
}
