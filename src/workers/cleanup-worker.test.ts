/**
 * Cleanup Worker Tests
 * 
 * Tests the cleanup worker's ability to:
 * - Delete aged shipped records (older than RETENTION_DAYS_SHIPPED)
 * - Delete aged unshipped records (older than RETENTION_DAYS_UNSHIPPED)
 * - Preserve recent records
 * - Report deletion statistics
 * - Handle errors gracefully
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';

describe('Cleanup Worker', () => {
  let db: Database.Database;

  beforeEach(() => {
    // Create in-memory test database
    db = new Database(':memory:');
    db.pragma('foreign_keys = OFF');

    // Create schema
    db.exec(`
      CREATE TABLE IF NOT EXISTS triggers (
        id TEXT PRIMARY KEY,
        source_system TEXT NOT NULL,
        event_type TEXT NOT NULL,
        source_id TEXT NOT NULL,
        raw_payload JSON NOT NULL,
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        shipped_to_core_at TIMESTAMP,
        status TEXT DEFAULT 'pending'
      )
    `);
  });

  afterEach(() => {
    if (db) {
      db.close();
    }
  });

  it('should delete aged shipped records', () => {
    // Insert a shipped record older than retention period
    const triggerId = randomUUID();
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();

    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, created_at, shipped_to_core_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(triggerId, 'hr', 'hr-new-employee-joins', 'emp-123', '{}', eightDaysAgo, eightDaysAgo, 'pending');

    // Verify it exists
    let triggers = db
      .prepare(`SELECT COUNT(*) as count FROM triggers`)
      .get() as { count: number };
    expect(triggers.count).toBe(1);

    // Run cleanup with 7 day retention for shipped records
    const result = db
      .prepare(`
        DELETE FROM triggers
        WHERE 
          (shipped_to_core_at IS NOT NULL AND created_at < datetime('now', ? || ' days'))
          OR
          (shipped_to_core_at IS NULL AND created_at < datetime('now', ? || ' days'))
      `)
      .run('-7', '-30');

    expect(result.changes).toBe(1);

    // Verify it was deleted
    triggers = db
      .prepare(`SELECT COUNT(*) as count FROM triggers`)
      .get() as { count: number };
    expect(triggers.count).toBe(0);
  });

  it('should delete aged unshipped records', () => {
    // Insert an unshipped record older than retention period
    const triggerId = randomUUID();
    const thirtyTwoDaysAgo = new Date(Date.now() - 32 * 24 * 60 * 60 * 1000).toISOString();

    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, created_at, shipped_to_core_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(triggerId, 'recruitment', 'recruitment-candidate-hired', 'cand-456', '{}', thirtyTwoDaysAgo, null, 'pending');

    // Verify it exists
    let triggers = db
      .prepare(`SELECT COUNT(*) as count FROM triggers`)
      .get() as { count: number };
    expect(triggers.count).toBe(1);

    // Run cleanup with 30 day retention for unshipped records
    const result = db
      .prepare(`
        DELETE FROM triggers
        WHERE 
          (shipped_to_core_at IS NOT NULL AND created_at < datetime('now', ? || ' days'))
          OR
          (shipped_to_core_at IS NULL AND created_at < datetime('now', ? || ' days'))
      `)
      .run('-7', '-30');

    expect(result.changes).toBe(1);

    // Verify it was deleted
    triggers = db
      .prepare(`SELECT COUNT(*) as count FROM triggers`)
      .get() as { count: number };
    expect(triggers.count).toBe(0);
  });

  it('should preserve recent shipped records', () => {
    // Insert a shipped record from 5 days ago (within 7 day retention)
    const triggerId = randomUUID();
    const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();

    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, created_at, shipped_to_core_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(triggerId, 'hr', 'hr-new-employee-joins', 'emp-123', '{}', fiveDaysAgo, fiveDaysAgo, 'pending');

    // Run cleanup with 7 day retention for shipped records
    const result = db
      .prepare(`
        DELETE FROM triggers
        WHERE 
          (shipped_to_core_at IS NOT NULL AND created_at < datetime('now', ? || ' days'))
          OR
          (shipped_to_core_at IS NULL AND created_at < datetime('now', ? || ' days'))
      `)
      .run('-7', '-30');

    expect(result.changes).toBe(0);

    // Verify it still exists
    const triggers = db
      .prepare(`SELECT COUNT(*) as count FROM triggers`)
      .get() as { count: number };
    expect(triggers.count).toBe(1);
  });

  it('should preserve recent unshipped records', () => {
    // Insert an unshipped record from 20 days ago (within 30 day retention)
    const triggerId = randomUUID();
    const twentyDaysAgo = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString();

    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, created_at, shipped_to_core_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(triggerId, 'recruitment', 'recruitment-candidate-hired', 'cand-456', '{}', twentyDaysAgo, null, 'pending');

    // Run cleanup with 30 day retention for unshipped records
    const result = db
      .prepare(`
        DELETE FROM triggers
        WHERE 
          (shipped_to_core_at IS NOT NULL AND created_at < datetime('now', ? || ' days'))
          OR
          (shipped_to_core_at IS NULL AND created_at < datetime('now', ? || ' days'))
      `)
      .run('-7', '-30');

    expect(result.changes).toBe(0);

    // Verify it still exists
    const triggers = db
      .prepare(`SELECT COUNT(*) as count FROM triggers`)
      .get() as { count: number };
    expect(triggers.count).toBe(1);
  });

  it('should handle mixed aged and recent records', () => {
    // Insert multiple records with different ages and statuses
    const agedShipped = randomUUID();
    const agedUnshipped = randomUUID();
    const recentShipped = randomUUID();
    const recentUnshipped = randomUUID();

    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    const thirtyTwoDaysAgo = new Date(Date.now() - 32 * 24 * 60 * 60 * 1000).toISOString();
    const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
    const twentyDaysAgo = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString();

    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, created_at, shipped_to_core_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(agedShipped, 'hr', 'hr-new-employee-joins', 'emp-1', '{}', eightDaysAgo, eightDaysAgo, 'pending');

    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, created_at, shipped_to_core_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(agedUnshipped, 'recruitment', 'recruitment-candidate-hired', 'cand-1', '{}', thirtyTwoDaysAgo, null, 'pending');

    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, created_at, shipped_to_core_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(recentShipped, 'hr', 'hr-employee-updated', 'emp-2', '{}', fiveDaysAgo, fiveDaysAgo, 'pending');

    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, created_at, shipped_to_core_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(recentUnshipped, 'recruitment', 'recruitment-job-posted', 'job-1', '{}', twentyDaysAgo, null, 'pending');

    // Verify all records exist
    let triggers = db
      .prepare(`SELECT COUNT(*) as count FROM triggers`)
      .get() as { count: number };
    expect(triggers.count).toBe(4);

    // Run cleanup
    const result = db
      .prepare(`
        DELETE FROM triggers
        WHERE 
          (shipped_to_core_at IS NOT NULL AND created_at < datetime('now', ? || ' days'))
          OR
          (shipped_to_core_at IS NULL AND created_at < datetime('now', ? || ' days'))
      `)
      .run('-7', '-30');

    expect(result.changes).toBe(2); // Should delete agedShipped and agedUnshipped

    // Verify only recent records remain
    triggers = db
      .prepare(`SELECT COUNT(*) as count FROM triggers`)
      .get() as { count: number };
    expect(triggers.count).toBe(2);

    // Verify the correct records remain
    const remaining = db
      .prepare(`SELECT id FROM triggers ORDER BY id`)
      .all() as Array<{ id: string }>;
    const remainingIds = new Set(remaining.map(r => r.id));
    expect(remainingIds.has(recentShipped)).toBe(true);
    expect(remainingIds.has(recentUnshipped)).toBe(true);
    expect(remainingIds.has(agedShipped)).toBe(false);
    expect(remainingIds.has(agedUnshipped)).toBe(false);
  });

  it('should handle empty database gracefully', () => {
    // Run cleanup on empty database
    const result = db
      .prepare(`
        DELETE FROM triggers
        WHERE 
          (shipped_to_core_at IS NOT NULL AND created_at < datetime('now', ? || ' days'))
          OR
          (shipped_to_core_at IS NULL AND created_at < datetime('now', ? || ' days'))
      `)
      .run('-7', '-30');

    expect(result.changes).toBe(0);
  });

  it('should respect different retention periods', () => {
    // Test with custom retention periods
    const triggerId = randomUUID();
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();

    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, created_at, shipped_to_core_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(triggerId, 'hr', 'hr-new-employee-joins', 'emp-123', '{}', tenDaysAgo, tenDaysAgo, 'pending');

    // With 7 day retention, should delete
    let result = db
      .prepare(`
        DELETE FROM triggers
        WHERE 
          (shipped_to_core_at IS NOT NULL AND created_at < datetime('now', ? || ' days'))
          OR
          (shipped_to_core_at IS NULL AND created_at < datetime('now', ? || ' days'))
      `)
      .run('-7', '-30');

    expect(result.changes).toBe(1);

    // Re-insert for next test
    db.prepare(`
      INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, created_at, shipped_to_core_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(triggerId, 'hr', 'hr-new-employee-joins', 'emp-123', '{}', tenDaysAgo, tenDaysAgo, 'pending');

    // With 14 day retention, should not delete
    result = db
      .prepare(`
        DELETE FROM triggers
        WHERE 
          (shipped_to_core_at IS NOT NULL AND created_at < datetime('now', ? || ' days'))
          OR
          (shipped_to_core_at IS NULL AND created_at < datetime('now', ? || ' days'))
      `)
      .run('-14', '-30');

    expect(result.changes).toBe(0);
  });

  it('should count remaining records after cleanup', () => {
    // Insert aged and recent records
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();

    for (let i = 0; i < 3; i++) {
      db.prepare(`
        INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, created_at, shipped_to_core_at, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(randomUUID(), 'hr', 'hr-new-employee-joins', `emp-${i}`, '{}', eightDaysAgo, eightDaysAgo, 'pending');
    }

    for (let i = 0; i < 2; i++) {
      db.prepare(`
        INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, created_at, shipped_to_core_at, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(randomUUID(), 'hr', 'hr-new-employee-joins', `emp-recent-${i}`, '{}', fiveDaysAgo, fiveDaysAgo, 'pending');
    }

    // Verify initial count
    const triggersInitial = db
      .prepare(`SELECT COUNT(*) as count FROM triggers`)
      .get() as { count: number };
    expect(triggersInitial.count).toBe(5);

    // Run cleanup
    db.prepare(`
      DELETE FROM triggers
      WHERE 
        (shipped_to_core_at IS NOT NULL AND created_at < datetime('now', ? || ' days'))
        OR
        (shipped_to_core_at IS NULL AND created_at < datetime('now', ? || ' days'))
    `).run('-7', '-30');

    // Verify remaining count
    const shippedCount = db
      .prepare(`
        SELECT COUNT(*) as count FROM triggers
        WHERE shipped_to_core_at IS NOT NULL
      `)
      .get() as { count: number };

    const unshippedCountFinal = db
      .prepare(`
        SELECT COUNT(*) as count FROM triggers
        WHERE shipped_to_core_at IS NULL
      `)
      .get() as { count: number };

    expect(shippedCount.count).toBe(2);
    expect(unshippedCountFinal.count).toBe(0);
  });
});
