// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'vitest';
import type { DatabaseConnection } from '../../src/persistence/database.js';
import { initializeDatabase } from '../../src/persistence/database.js';

const databases: DatabaseConnection[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) {
    database.close();
  }
});

describe('Sync Bootstrap activation persistence', () => {
  it('records caller-owned provenance and the persisted Action count', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);

    const result = database.recordSyncBootstrapActivation({
      transactionId: 'bootstrap-run-1',
      sourceSystem: 'orders',
      eventType: 'orders-bootstrap-activated',
      sourceId: 'order-activation-1',
      actions: [{
        actionIndex: 0,
        targetSystem: 'fulfillment',
        transformedPayload: { orderId: 'order-1' },
        operation: 'fulfillment.createOrder',
      }],
      payload: { bootstrapRunId: 'bootstrap-run-1' },
    });

    expect(result).toEqual({
      triggerId: 'bootstrap-run-1',
      actionCount: 1,
      deliveryStatus: 'PENDING',
    });
    expect(database.prepare(`
      SELECT source_system, event_type, source_id, status
      FROM triggers
      WHERE id = ?
    `).get('bootstrap-run-1')).toEqual({
      source_system: 'orders',
      event_type: 'orders-bootstrap-activated',
      source_id: 'order-activation-1',
      status: 'processed',
    });
  });

  it('reports missing approved records with generic activation terminology', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    database.exec(`
      INSERT INTO systems (id, name, type)
      VALUES
        ('system-source', 'Source', 'api'),
        ('system-target', 'Target', 'api');
      INSERT INTO entities (id, name, zod_schema)
      VALUES ('entity-order', 'Order', '{}');
      INSERT INTO polling_runs (
        id, system_id, entity_id, completed_at, record_count, status
      ) VALUES
        ('poll-source', 'system-source', 'entity-order', CURRENT_TIMESTAMP, 1, 'SUCCESS'),
        ('poll-target', 'system-target', 'entity-order', CURRENT_TIMESTAMP, 0, 'SUCCESS');
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, source_polling_run_id, target_polling_run_id, status
      ) VALUES (
        'bootstrap-run-2', 'orders-to-fulfillment',
        'system-source', 'system-target', 'entity-order', 'sync-run-2',
        'poll-source', 'poll-target', 'SUCCESS'
      );
      INSERT INTO sync_logs (
        id, system_id, entity_id, external_id, payload, identity_projection,
        transfer_projection, source_representation, sync_run_id, polling_run_id
      ) VALUES (
        'source-log-1', 'system-source', 'entity-order', 'order-1', '{}',
        '{}', '{}', '{}', 'sync-run-2', 'poll-source'
      );
      INSERT INTO sync_bootstrap_outcomes (
        bootstrap_run_id, system_id, external_id, outcome, reason,
        candidate_ids, proposal
      ) VALUES (
        'bootstrap-run-2', 'system-source', 'order-1', 'AUTO_MATCH',
        'EXACT_MATCH', '["missing-target-record"]',
        '{"targetSystemRecordId":"missing-target-record"}'
      );
    `);

    expect(() => database.getSyncBootstrapActivationPlan('bootstrap-run-2'))
      .toThrow(
        'Approved Target System Record missing-target-record was not found ' +
          'in the Canonical Entity snapshot',
      );
  });
});
