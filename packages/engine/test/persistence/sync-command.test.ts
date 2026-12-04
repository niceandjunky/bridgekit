// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'vitest';
import { defineSyncPersistenceContribution } from '../../src/contracts/sync-persistence.js';
import type { DatabaseConnection } from '../../src/persistence/database.js';
import { initializeDatabase } from '../../src/persistence/database.js';

const databases: DatabaseConnection[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) {
    database.close();
  }
});

describe('Sync persistence commands', () => {
  it('returns stable identity and revision for a begun Bootstrap run', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);

    const result = database.sync.execute({
      kind: 'BEGIN_BOOTSTRAP',
      bootstrapRunId: 'bootstrap-run-1',
      processName: 'orders-to-fulfillment',
      sourceSystemId: 'orders',
      targetSystemId: 'fulfillment',
      entityId: 'order',
      syncRunId: 'sync-run-1',
    });

    expect(result).toMatchObject({
      bootstrapRunId: 'bootstrap-run-1',
      processName: 'orders-to-fulfillment',
      phase: 'BOOTSTRAPPING',
      syncRunId: 'sync-run-1',
    });
    expect(result.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    })).toEqual(result);
  });

  it('rejects a Bootstrap command made from a stale revision', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const begun = database.sync.execute({
      kind: 'BEGIN_BOOTSTRAP',
      bootstrapRunId: 'bootstrap-run-2',
      processName: 'orders-to-fulfillment',
      sourceSystemId: 'orders',
      targetSystemId: 'fulfillment',
      entityId: 'order',
      syncRunId: 'sync-run-2',
    });
    database.sync.execute({
      kind: 'FAIL_BOOTSTRAP',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-2',
      expectedRevision: begun.revision,
      message: 'first failure',
    });

    expect(() => database.sync.execute({
      kind: 'FAIL_BOOTSTRAP',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'bootstrap-run-2',
      expectedRevision: begun.revision,
      message: 'stale failure',
    })).toThrow(/stale revision/i);
    expect(database.prepare(`
      SELECT error_message
      FROM sync_bootstrap_runs
      WHERE id = ?
    `).get('bootstrap-run-2')).toEqual({
      error_message: 'first failure',
    });
  });

  it('completes polling through one revision-bearing command result', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    database.exec(`
      INSERT INTO systems (id, name, type)
      VALUES ('orders', 'Orders', 'api');
      INSERT INTO entities (id, name, zod_schema)
      VALUES ('order', 'Order', '{}');
    `);
    database.sync.execute({
      kind: 'BEGIN_POLLING',
      pollingRunId: 'poll-command-1',
      systemId: 'orders',
      entityId: 'order',
    });

    const result = database.sync.execute({
      kind: 'COMPLETE_POLLING',
      pollingRunId: 'poll-command-1',
      systemId: 'orders',
      entityId: 'order',
      syncRunId: 'sync-command-1',
      records: [{
        id: 'source-log-command-1',
        externalId: 'order-1',
        identifier: null,
        mappingExternalIdAliases: [],
        sourceRepresentation: { id: 'order-1' },
        identityProjection: { id: 'order-1' },
        transferProjection: { id: 'order-1' },
        observationMetadata: {},
      }],
    });

    expect(result).toMatchObject({
      kind: 'COMPLETE_POLLING',
      occurrenceId: 'poll-command-1',
      state: 'SUCCESS',
    });
    expect(result.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(database.prepare(`
      SELECT status, record_count
      FROM polling_runs
      WHERE id = ?
    `).get('poll-command-1')).toEqual({
      status: 'SUCCESS',
      record_count: 1,
    });
  });

  it('returns durable invariants from a registered aggregate contribution', () => {
    const contribution = defineSyncPersistenceContribution({
      kind: 'APPLY_SYNC_PROCESS_CONTRIBUTION',
      name: 'orders-sync',
      parse: (input) => {
        if (
          typeof input !== 'object' ||
          input === null ||
          typeof (input as { systemId?: unknown }).systemId !== 'string'
        ) {
          throw new Error('systemId is required');
        }
        return { systemId: (input as { systemId: string }).systemId };
      },
      parseOutcome: (outcome) => {
        if (
          typeof outcome !== 'object' ||
          outcome === null
        ) {
          throw new Error('invalid outcome');
        }
        const parsed = outcome as {
          state?: unknown;
          invariant?: { registeredSystemId?: unknown };
        };
        if (
          parsed.state !== 'RECORDED' ||
          typeof parsed.invariant?.registeredSystemId !== 'string'
        ) {
          throw new Error('invalid outcome');
        }
        return {
          state: 'RECORDED' as const,
          invariant: {
            registeredSystemId: parsed.invariant.registeredSystemId,
          },
        };
      },
      contribute: ({ systemId }) => {
        database.prepare(`
          INSERT INTO systems (id, name, type)
          VALUES (?, ?, ?)
        `).run(systemId, 'Orders', 'api');
        return {
          state: 'RECORDED',
          invariant: { registeredSystemId: systemId },
        };
      },
      verify: ({ systemId }, outcome) => {
        expect(database.prepare(`
          SELECT id
          FROM systems
          WHERE id = ?
        `).get(systemId)).toEqual({
          id: outcome.invariant.registeredSystemId,
        });
      },
    });
    const database = initializeDatabase(':memory:', undefined, undefined, {
      contributions: [contribution],
    });
    databases.push(database);

    const result = database.sync.execute(contribution.command(
      'sync-contribution-1',
      { systemId: 'orders-contribution' },
    ));

    expect(result).toMatchObject({
      kind: 'APPLY_SYNC_PROCESS_CONTRIBUTION',
      occurrenceId: 'sync-contribution-1',
      state: 'RECORDED',
      invariant: { registeredSystemId: 'orders-contribution' },
    });
    expect(result.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(database.prepare(`
      SELECT id
      FROM systems
      WHERE id = 'orders-contribution'
    `).get()).toEqual({ id: 'orders-contribution' });
  });

  it('rolls back a registered aggregate contribution as one command', () => {
    const contribution = defineSyncPersistenceContribution({
      kind: 'APPLY_SYNC_PROCESS_CONTRIBUTION',
      name: 'orders-sync-failure',
      parse: (input) => input,
      parseOutcome: (outcome) => {
        if (
          typeof outcome !== 'object' ||
          outcome === null ||
          !('state' in outcome) ||
          outcome.state !== 'FAILED' ||
          !('invariant' in outcome) ||
          typeof outcome.invariant !== 'object'
        ) {
          throw new Error('invalid failed contribution outcome');
        }
        return {
          state: 'FAILED' as const,
          invariant: {},
        };
      },
      contribute: () => {
        database.prepare(`
          INSERT INTO systems (id, name, type)
          VALUES ('transactional', 'Transactional', 'api')
        `).run();
        return {
          state: 'FAILED' as const,
          invariant: {},
        };
      },
      verify: () => {
        throw new Error('durable invariant verification failed');
      },
    });
    const database = initializeDatabase(':memory:', undefined, undefined, {
      contributions: [contribution],
    });
    databases.push(database);

    expect(() => database.sync.execute(contribution.command(
      'sync-contribution-2',
      undefined,
    ))).toThrow('durable invariant verification failed');
    expect(database.prepare(`
      SELECT id
      FROM systems
      WHERE id = 'transactional'
    `).get()).toBeUndefined();
  });

  it('completes reconciliation through the same command module', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    database.exec(`
      INSERT INTO systems (id, name, type)
      VALUES
        ('orders', 'Orders', 'api'),
        ('fulfillment', 'Fulfillment', 'api');
      INSERT INTO entities (id, name, zod_schema)
      VALUES ('order', 'Order', '{}');
    `);
    database.sync.execute({
      kind: 'BEGIN_POLLING',
      pollingRunId: 'poll-reconciliation-command-1',
      systemId: 'orders',
      entityId: 'order',
    });
    database.sync.execute({
      kind: 'COMPLETE_POLLING',
      pollingRunId: 'poll-reconciliation-command-1',
      systemId: 'orders',
      entityId: 'order',
      syncRunId: 'sync-command-1',
      records: [],
    });
    database.sync.execute({
      kind: 'BEGIN_RECONCILIATION',
      reconciliationRunId: 'reconciliation-command-1',
      sourceSystemId: 'orders',
      targetSystemId: 'fulfillment',
      entityId: 'order',
    });

    const result = database.sync.execute({
      kind: 'COMPLETE_RECONCILIATION',
      reconciliationRunId: 'reconciliation-command-1',
      result: {
        matchedCount: 1,
        unmappedCount: 0,
        pendingManualReviewCount: 0,
        status: 'SUCCESS',
        policySatisfied: true,
      },
    });

    expect(result).toMatchObject({
      kind: 'COMPLETE_RECONCILIATION',
      occurrenceId: 'reconciliation-command-1',
      state: 'SUCCESS',
    });
    expect(result.revision).toMatch(/^[a-f0-9]{64}$/);
  });
});
