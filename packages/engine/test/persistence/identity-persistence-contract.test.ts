// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createAsyncEntityPersistenceContribution,
} from '../../src/contracts/entity-persistence.js';
import {
  defineSyncPersistenceContribution,
  type ReconciliationMappingUpdate,
  type ReconciliationDesiredProjection,
} from '../../src/contracts/sync-persistence.js';
import {
  executeEngineMappingReplacement,
  getAsyncEngineIdentityState,
  registerSyncEngineIdentityState,
  type AsyncEngineIdentityState,
  type SyncEngineMappingPersistenceEffects,
} from '../../src/persistence/engine-identity-state.js';
import {
  getSelectedSyncStorageCapabilities,
} from '../../src/persistence/sync-storage-capabilities.js';
import type {
  AppPersistenceOptions,
  AsyncAppPersistence,
} from '../../src/persistence/app-persistence-contract.js';
import {
  allAppDatabaseCases,
  openTestAppPersistence,
  type TestAppDatabaseCase,
} from '../support/live-app-database.js';

interface IdentityFixture {
  readonly entityId: string;
  readonly sourceSystemId: string;
  readonly targetSystemId: string;
  readonly persistence: AsyncAppPersistence;
  readonly identity: AsyncEngineIdentityState;
  close(): Promise<void>;
}

type MappingFailureStage = 'archive' | 'insert' | 'reactivate';

async function installMappingFailureTrigger(
  testCase: TestAppDatabaseCase,
  persistence: AsyncAppPersistence,
  stage: MappingFailureStage,
  externalId: string,
): Promise<() => Promise<void>> {
  const suffix = randomUUID().replaceAll('-', '');
  const triggerName = `identity_fail_${stage}_${suffix}`;
  const functionName = `identity_fail_${stage}_fn_${suffix}`;

  if (testCase.driver === 'postgres') {
    await persistence.execute(`
      CREATE FUNCTION ${functionName}() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.external_id = '${externalId}'
          ${stage === 'insert'
            ? ''
            : stage === 'reactivate'
              ? "AND OLD.state <> 'MAPPED' AND NEW.state = 'MAPPED'"
              : "AND OLD.state = 'MAPPED' AND NEW.state = 'ARCHIVED'"}
        THEN
          RAISE EXCEPTION 'injected identity mapping failure';
        END IF;
        RETURN NEW;
      END
      $$
    `);
    await persistence.execute(`
      CREATE TRIGGER ${triggerName}
      BEFORE ${stage === 'insert' ? 'INSERT' : 'UPDATE'} ON mappings
      FOR EACH ROW EXECUTE FUNCTION ${functionName}()
    `);
    return async () => {
      await persistence.execute(
        `DROP TRIGGER IF EXISTS ${triggerName} ON mappings`,
      );
      await persistence.execute(
        `DROP FUNCTION IF EXISTS ${functionName}()`,
      );
    };
  }

  if (testCase.driver === 'mysql') {
    const constraintName = `${triggerName}_check`;
    await persistence.execute(`
      ALTER TABLE mappings
      ADD CONSTRAINT ${constraintName}
      CHECK (
        external_id <> '${externalId}'
        ${stage === 'insert'
          ? ''
          : stage === 'reactivate'
            ? "OR state <> 'MAPPED'"
            : "OR state = 'MAPPED'"}
      )
    `);
    return async () => {
      await persistence.execute(
        `ALTER TABLE mappings DROP CHECK ${constraintName}`,
      );
    };
  }

  if (testCase.driver === 'mariadb') {
    await persistence.execute(`
      CREATE TRIGGER ${triggerName}
      BEFORE ${stage === 'insert' ? 'INSERT' : 'UPDATE'} ON mappings
      FOR EACH ROW
      BEGIN
        IF NEW.external_id = '${externalId}'
          ${stage === 'insert'
            ? ''
            : stage === 'reactivate'
              ? "AND OLD.state <> 'MAPPED' AND NEW.state = 'MAPPED'"
              : "AND OLD.state = 'MAPPED' AND NEW.state = 'ARCHIVED'"}
        THEN
          SIGNAL SQLSTATE '45000' SET
            MESSAGE_TEXT = 'injected identity mapping failure';
        END IF;
      END
    `);
    return async () => {
      await persistence.execute(`DROP TRIGGER IF EXISTS ${triggerName}`);
    };
  }

  await persistence.execute(`
    CREATE TRIGGER ${triggerName}
    BEFORE ${stage === 'insert' ? 'INSERT' : 'UPDATE'} ON mappings
    WHEN NEW.external_id = '${externalId}'
      ${stage === 'insert'
        ? ''
        : stage === 'reactivate'
          ? "AND OLD.state <> 'MAPPED' AND NEW.state = 'MAPPED'"
          : "AND OLD.state = 'MAPPED' AND NEW.state = 'ARCHIVED'"}
    BEGIN
      SELECT RAISE(ABORT, 'injected identity mapping failure');
    END
  `);
  return async () => {
    await persistence.execute(`DROP TRIGGER IF EXISTS ${triggerName}`);
  };
}

async function openIdentityFixture(
  testCase: TestAppDatabaseCase,
  syncContributions?: AppPersistenceOptions['syncContributions'],
): Promise<IdentityFixture> {
  const suffix = randomUUID();
  const entityId = `identity-entity-${suffix}`;
  const sourceSystemId = `identity-source-${suffix}`;
  const targetSystemId = `identity-target-${suffix}`;
  const migrationName = `identity-projections-${suffix}`;
  const persistence = await openTestAppPersistence(testCase, {
    entityPersistence: createAsyncEntityPersistenceContribution({
      migrations: [{
        name: migrationName,
        apply: (database) => database.execute(`
          CREATE TABLE desired_projections (
            entity_id VARCHAR(64) NOT NULL,
            internal_id VARCHAR(64) NOT NULL,
            source_system_id VARCHAR(64) NOT NULL,
            source_external_id VARCHAR(64) NOT NULL,
            target_system_id VARCHAR(64) NOT NULL,
            projection JSON NOT NULL,
            source_present BOOLEAN NOT NULL,
            delivered_projection JSON,
            delivered_at TIMESTAMP,
            updated_at TIMESTAMP,
            polling_run_id VARCHAR(128),
            source_version_kind VARCHAR(32),
            source_version VARCHAR(128),
            desire_generation INTEGER,
            PRIMARY KEY (
              entity_id,
              source_system_id,
              internal_id,
              target_system_id
            )
          )
        `),
      }],
    }),
    ...(syncContributions === undefined ? {} : { syncContributions }),
  });

  try {
    await persistence.execute(
      'INSERT INTO entities (id, name, zod_schema) VALUES (?, ?, ?)',
      [entityId, entityId, '{}'],
    );
    await persistence.execute(
      `INSERT INTO systems (id, name, type)
       VALUES (?, ?, ?), (?, ?, ?)`,
      [
        sourceSystemId,
        sourceSystemId,
        'contract',
        targetSystemId,
        targetSystemId,
        'contract',
      ],
    );

    return {
      entityId,
      sourceSystemId,
      targetSystemId,
      persistence,
      identity: getAsyncEngineIdentityState(persistence),
      close: async () => {
        try {
          await persistence.execute(
            'DROP TABLE IF EXISTS desired_projections',
          );
          await persistence.execute(
            'DELETE FROM _entity_schema_version WHERE name = ?',
            [migrationName],
          );
        } finally {
          await persistence.close();
        }
      },
    };
  } catch (error) {
    await persistence.close();
    throw error;
  }
}

function parseProjection(
  value: string | Record<string, unknown>,
): Record<string, unknown> {
  return typeof value === 'string'
    ? JSON.parse(value) as Record<string, unknown>
    : value;
}

function timestampValue(value: string | Date): number {
  return new Date(value).getTime();
}

describe('Engine Identity State persistence contract', () => {
  it.each(allAppDatabaseCases())(
    'routes direct and transaction-bound APP Identity mutations on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      const internalId = `contract-${randomUUID()}`;

      try {
        await fixture.persistence.replaceMapping(
          fixture.entityId,
          internalId,
          fixture.targetSystemId,
          'external-direct',
        );
        await expect(fixture.persistence.resolveMapping(
          fixture.entityId,
          internalId,
          fixture.targetSystemId,
        )).resolves.toBe('external-direct');

        await expect(fixture.persistence.transaction(async (transaction) => {
          await transaction.replaceMapping(
            fixture.entityId,
            internalId,
            fixture.targetSystemId,
            'external-rolled-back',
          );
          throw new Error('rollback identity mutation');
        })).rejects.toThrow('rollback identity mutation');

        await expect(fixture.persistence.resolveMapping(
          fixture.entityId,
          internalId,
          fixture.targetSystemId,
        )).resolves.toBe('external-direct');

        await fixture.persistence.transaction(async (transaction) => {
          await transaction.archiveMapping(
            fixture.entityId,
            internalId,
            fixture.targetSystemId,
          );
        });
        await expect(fixture.persistence.resolveMapping(
          fixture.entityId,
          internalId,
          fixture.targetSystemId,
        )).resolves.toBeUndefined();
      } finally {
        await fixture.close();
      }
    },
  );

  it('archives conflicts before reactivating an exact mapping', () => {
    const events: string[] = [];
    const effects: SyncEngineMappingPersistenceEffects = {
      mode: 'sync',
      transaction: (operation) => operation({
        loadActiveMappings: () => {
          events.push('load-active');
          return [{
            id: 'conflict-id',
            internalId: 'canonical-conflict',
            externalId: 'external-exact',
          }, {
            id: 'exact-id',
            internalId: 'canonical-exact',
            externalId: 'external-conflict',
          }];
        },
        loadActiveMappingsForArchival: () => {
          throw new Error('Replacement must not load archival references');
        },
        archiveMappings: (mappingIds) => {
          events.push(`archive:${mappingIds.join(',')}`);
        },
        loadInactiveMapping: () => {
          events.push('load-inactive');
          return { id: 'inactive-exact-id' };
        },
        reactivateMapping: (mappingId) => {
          events.push(`reactivate:${mappingId}`);
        },
        insertMapping: () => {
          throw new Error('Exact inactive Mapping must be reactivated');
        },
      }),
    };

    executeEngineMappingReplacement({
      entityId: 'entity-1',
      internalId: 'canonical-exact',
      systemId: 'system-1',
      externalId: 'external-exact',
    }, effects);

    expect(events).toEqual([
      'load-active',
      'archive:conflict-id,exact-id',
      'load-inactive',
      'reactivate:inactive-exact-id',
    ]);
  });

  it('delegates synchronous identity state to semantic effects', () => {
    const persistedMappings: Array<{
      readonly entityId: string;
      readonly internalId: string;
      readonly systemId: string;
      readonly externalId: string;
    }> = [];
    const deliveredWrites: Array<{ readonly deliveredAt: string }> = [];
    const desiredWrites: unknown[] = [];
    const identity = registerSyncEngineIdentityState({}, {
      effects: {
        loadCanonicalIdentityCandidates: () => [],
        loadTargetMappingCandidates: () => [],
        loadMappedTargetCandidates: () => [],
        mappingPersistence: {
          mode: 'sync',
          transaction: (operation) => operation({
            loadActiveMappings: () => [],
            archiveMappings: () => undefined,
            loadInactiveMapping: () => undefined,
            reactivateMapping: () => undefined,
            insertMapping: (input) => {
              persistedMappings.push(input);
            },
          }),
        },
        persistDeliveredProjection: (input) => {
          deliveredWrites.push(input);
        },
        loadDesiredProjectionState: () => ({
          deliveredProjection: { version: 1 },
          deliveredAt: '2026-01-01T00:00:00.000Z',
        }),
        persistDesiredProjection: (input) => {
          desiredWrites.push(input);
        },
      },
    });

    identity.replaceMapping({
      entityId: 'entity-1',
      internalId: 'canonical-1',
      systemId: 'system-1',
      externalId: 'external-1',
    });
    const beforeDelivery = Date.now();
    identity.recordDeliveredProjection({
      entityId: 'entity-1',
      internalId: 'canonical-1',
      targetSystemId: 'target-1',
      projection: { version: 2 },
    });
    const afterDelivery = Date.now();
    identity.updateDesiredProjection({
      entityId: 'entity-1',
      internalId: 'canonical-1',
      sourceSystemId: 'source-1',
      sourceExternalId: 'source-external-1',
      targetSystemId: 'target-1',
      projection: { version: 2 },
      sourcePresent: true,
      pollingRunId: 'poll-1',
      desireGeneration: 2,
    });

    expect(persistedMappings).toEqual([{
      entityId: 'entity-1',
      internalId: 'canonical-1',
      systemId: 'system-1',
      externalId: 'external-1',
    }]);
    expect(deliveredWrites).toHaveLength(1);
    expect(deliveredWrites[0]).toMatchObject({
      entityId: 'entity-1',
      internalId: 'canonical-1',
      targetSystemId: 'target-1',
      projection: { version: 2 },
    });
    const deliveredAt = deliveredWrites[0]!.deliveredAt;
    expect(new Date(deliveredAt).getTime()).toBeGreaterThanOrEqual(
      beforeDelivery,
    );
    expect(new Date(deliveredAt).getTime()).toBeLessThanOrEqual(afterDelivery);
    expect(desiredWrites).toEqual([{
      entityId: 'entity-1',
      internalId: 'canonical-1',
      sourceSystemId: 'source-1',
      sourceExternalId: 'source-external-1',
      targetSystemId: 'target-1',
      projection: { version: 2 },
      sourcePresent: true,
      pollingRunId: 'poll-1',
      desireGeneration: 2,
      deliveredProjection: { version: 1 },
      deliveredAt: '2026-01-01T00:00:00.000Z',
    }]);
    expect(identity).not.toHaveProperty('effects');
  });

  it('rejects direct Delivered Projection updates without desired state', () => {
    const identity = registerSyncEngineIdentityState({}, {
      effects: {
        loadCanonicalIdentityCandidates: () => [],
        loadTargetMappingCandidates: () => [],
        loadMappedTargetCandidates: () => [],
        mappingPersistence: {
          mode: 'sync',
          transaction: (operation) => operation({
            loadActiveMappings: () => [],
            archiveMappings: () => undefined,
            loadInactiveMapping: () => undefined,
            reactivateMapping: () => undefined,
            insertMapping: () => undefined,
          }),
        },
        persistDeliveredProjection: () => undefined,
        loadDesiredProjectionState: () => undefined,
        persistDesiredProjection: () => undefined,
      },
    });

    expect(() => identity.recordDeliveredProjection({
      entityId: 'entity-1',
      internalId: 'missing-desired-state',
      targetSystemId: 'target-1',
      projection: { version: 1 },
    })).toThrow(
      'No desired projection exists for entity-1:missing-desired-state ' +
        'and target-1',
    );
  });

  it.each(allAppDatabaseCases())(
    'resolves canonical identity through active mappings on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      try {
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-1',
          systemId: fixture.sourceSystemId,
          externalId: 'source-old',
        });
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-1',
          systemId: fixture.sourceSystemId,
          externalId: 'source-current',
        });

        await expect(fixture.identity.resolveCanonicalIdentity({
          entityId: fixture.entityId,
          systemId: fixture.sourceSystemId,
          externalId: 'source-old',
        })).resolves.toBeUndefined();
        await expect(fixture.identity.resolveCanonicalIdentity({
          entityId: fixture.entityId,
          systemId: fixture.sourceSystemId,
          externalId: 'source-current',
        })).resolves.toBe('canonical-1');
        const storage = getSelectedSyncStorageCapabilities(fixture.persistence);
        await expect(Promise.resolve(
          storage.identityDesiredState.resolveCanonicalIdentity({
            entityId: fixture.entityId,
            systemId: fixture.sourceSystemId,
            externalId: 'source-old',
          }),
        )).resolves.toEqual({ kind: 'MISSING' });
        await expect(Promise.resolve(
          storage.identityDesiredState.resolveCanonicalIdentity({
            entityId: fixture.entityId,
            systemId: fixture.sourceSystemId,
            externalId: 'source-current',
          }),
        )).resolves.toEqual({
          kind: 'FOUND',
          value: { internalId: 'canonical-1' },
        });
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'reports semantic reconciliation mapping mutation outcomes on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      const mapped: ReconciliationMappingUpdate = {
        log: {
          id: `mapped-log-${fixture.sourceSystemId}`,
          system_id: fixture.sourceSystemId,
          external_id: 'mapped-source',
          identifier: null,
          payload: '{}',
          transfer_projection: '{}',
          polling_run_id: 'mapping-contract-poll',
        },
        internalId: 'mapped-internal',
        state: 'MAPPED',
      };
      const candidate: ReconciliationMappingUpdate = {
        log: {
          ...mapped.log,
          id: `candidate-log-${fixture.sourceSystemId}`,
          external_id: 'candidate-source',
        },
        internalId: 'candidate-internal',
        state: 'UNMAPPED',
      };
      const storage =
        getSelectedSyncStorageCapabilities(fixture.persistence);

      try {
        await expect(Promise.resolve(
          storage.identityDesiredState.upsertReconciliationMapping({
            entityId: fixture.entityId,
            mapping: mapped,
          }),
        )).resolves.toEqual({ kind: 'APPLIED', affectedRows: 1 });
        await expect(Promise.resolve(
          storage.identityDesiredState.upsertReconciliationMapping({
            entityId: fixture.entityId,
            mapping: mapped,
          }),
        )).resolves.toEqual({ kind: 'NO_CHANGE', affectedRows: 0 });
        await expect(Promise.resolve(
          storage.identityDesiredState.findReconciliationIdentity({
            entityId: fixture.entityId,
            log: mapped.log,
            state: 'ACTIVE',
          }),
        )).resolves.toEqual({
          kind: 'FOUND',
          value: { internalId: mapped.internalId },
        });
        await expect(Promise.resolve(
          storage.identityDesiredState.findReconciliationIdentity({
            entityId: fixture.entityId,
            log: mapped.log,
            state: 'UNMAPPED',
          }),
        )).resolves.toEqual({ kind: 'MISSING' });

        await expect(Promise.resolve(
          storage.identityDesiredState.upsertReconciliationMapping({
            entityId: fixture.entityId,
            mapping: candidate,
          }),
        )).resolves.toEqual({ kind: 'APPLIED', affectedRows: 1 });
        await expect(Promise.resolve(
          storage.identityDesiredState.upsertReconciliationMapping({
            entityId: fixture.entityId,
            mapping: candidate,
          }),
        )).resolves.toEqual({ kind: 'NO_CHANGE', affectedRows: 0 });
        await expect(Promise.resolve(
          storage.identityDesiredState.archiveSupersededMappings({
            entityId: fixture.entityId,
            logs: [candidate.log],
            desiredMappings: new Map([
              [candidate.log.id, [candidate]],
            ]),
            outcomes: new Map([[candidate.log.id, 'UNMAPPED']]),
          }),
        )).resolves.toEqual({ kind: 'NO_CHANGE', affectedRows: 0 });
        await expect(Promise.resolve(
          storage.identityDesiredState.archiveSupersededMappings({
            entityId: fixture.entityId,
            logs: [candidate.log],
            desiredMappings: new Map(),
            outcomes: new Map([[candidate.log.id, 'UNMAPPED']]),
          }),
        )).resolves.toEqual({ kind: 'APPLIED', affectedRows: 1 });
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'prefers the exact System over its legacy alias on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      const legacySystemId = `system-${fixture.sourceSystemId}`;
      try {
        await fixture.persistence.execute(
          'INSERT INTO systems (id, name, type) VALUES (?, ?, ?)',
          [legacySystemId, legacySystemId, 'contract'],
        );
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-legacy-alias',
          systemId: legacySystemId,
          externalId: 'shared-system-record',
        });
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-exact-system',
          systemId: fixture.sourceSystemId,
          externalId: 'shared-system-record',
        });

        await expect(fixture.identity.resolveCanonicalIdentity({
          entityId: fixture.entityId,
          systemId: fixture.sourceSystemId,
          externalId: 'shared-system-record',
        })).resolves.toBe('canonical-exact-system');
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'resolves the active target mapping on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      try {
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-1',
          systemId: fixture.targetSystemId,
          externalId: 'target-1',
        });

        await expect(fixture.identity.resolveTargetMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-1',
          targetSystemId: fixture.targetSystemId,
        })).resolves.toBe('target-1');
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'prefers a Canonical Identity over an external identity reference on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      try {
        for (const mapping of [{
          internalId: 'canonical-from-external-reference',
          systemId: fixture.sourceSystemId,
          externalId: 'accepted-reference',
        }, {
          internalId: 'canonical-from-external-reference',
          systemId: fixture.targetSystemId,
          externalId: 'target-from-external-reference',
        }, {
          internalId: 'accepted-reference',
          systemId: fixture.sourceSystemId,
          externalId: 'other-source-reference',
        }, {
          internalId: 'accepted-reference',
          systemId: fixture.targetSystemId,
          externalId: 'target-from-canonical-reference',
        }]) {
          await fixture.identity.replaceMapping({
            entityId: fixture.entityId,
            ...mapping,
          });
        }

        await expect(fixture.identity.resolveTargetMapping({
          entityId: fixture.entityId,
          internalId: 'accepted-reference',
          targetSystemId: fixture.targetSystemId,
        })).resolves.toBe('target-from-canonical-reference');
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'resolves the active target mapping by external identity on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      try {
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-external-reference',
          systemId: fixture.sourceSystemId,
          externalId: 'source-external-reference',
        });
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-external-reference',
          systemId: fixture.targetSystemId,
          externalId: 'target-external-reference',
        });

        await expect(fixture.identity.resolveTargetMapping({
          entityId: fixture.entityId,
          internalId: 'source-external-reference',
          targetSystemId: fixture.targetSystemId,
        })).resolves.toBe('target-external-reference');
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'returns mapped target state with its Delivered Projection on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      try {
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-state',
          systemId: fixture.targetSystemId,
          externalId: 'target-state',
        });
        await fixture.identity.updateDesiredProjection({
          entityId: fixture.entityId,
          internalId: 'canonical-state',
          sourceSystemId: fixture.sourceSystemId,
          sourceExternalId: 'source-state',
          targetSystemId: fixture.targetSystemId,
          projection: { version: 1 },
          sourcePresent: true,
          pollingRunId: 'state-poll',
          desireGeneration: 1,
        });
        await fixture.identity.recordDeliveredProjection({
          entityId: fixture.entityId,
          internalId: 'canonical-state',
          targetSystemId: fixture.targetSystemId,
          projection: { version: 1, delivered: true },
        });

        await expect(fixture.identity.loadMappedTargetState({
          entityId: fixture.entityId,
          internalId: 'canonical-state',
          targetSystemId: fixture.targetSystemId,
        })).resolves.toEqual({
          externalId: 'target-state',
          deliveredProjection: { version: 1, delivered: true },
        });
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'returns mapped target state without projection state on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      try {
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-without-projection',
          systemId: fixture.targetSystemId,
          externalId: 'target-without-projection',
        });

        await expect(fixture.identity.loadMappedTargetState({
          entityId: fixture.entityId,
          internalId: 'canonical-without-projection',
          targetSystemId: fixture.targetSystemId,
        })).resolves.toEqual({
          externalId: 'target-without-projection',
          deliveredProjection: undefined,
        });
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'keeps an exact active replacement unchanged on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      try {
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-no-op',
          systemId: fixture.sourceSystemId,
          externalId: 'source-exact',
        });
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-no-op',
          systemId: fixture.sourceSystemId,
          externalId: 'source-exact',
        });

        await expect(fixture.identity.resolveTargetMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-no-op',
          targetSystemId: fixture.sourceSystemId,
        })).resolves.toBe('source-exact');
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'rejects Delivered Projection updates without desired state on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      try {
        await expect(fixture.identity.recordDeliveredProjection({
          entityId: fixture.entityId,
          internalId: 'missing-desired-state',
          targetSystemId: fixture.targetSystemId,
          projection: { version: 1, state: 'delivered' },
        })).rejects.toThrow(
          `No desired projection exists for ${fixture.entityId}:` +
            `missing-desired-state and ${fixture.targetSystemId}`,
        );
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'updates every Desired Projection for the delivered identity on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      const secondSourceSystemId = `${fixture.sourceSystemId}-second`;
      try {
        await fixture.persistence.execute(
          'INSERT INTO systems (id, name, type) VALUES (?, ?, ?)',
          [secondSourceSystemId, secondSourceSystemId, 'contract'],
        );
        for (const [sourceSystemId, sourceExternalId] of [
          [fixture.sourceSystemId, 'projection-source-first'],
          [secondSourceSystemId, 'projection-source-second'],
        ]) {
          await fixture.identity.updateDesiredProjection({
            entityId: fixture.entityId,
            internalId: 'shared-delivered-identity',
            sourceSystemId,
            sourceExternalId,
            targetSystemId: fixture.targetSystemId,
            projection: { sourceExternalId },
            sourcePresent: true,
            pollingRunId: `poll-${sourceExternalId}`,
            desireGeneration: 1,
          });
        }

        await fixture.identity.recordDeliveredProjection({
          entityId: fixture.entityId,
          internalId: 'shared-delivered-identity',
          targetSystemId: fixture.targetSystemId,
          projection: { version: 1, state: 'delivered' },
        });

        const rows = (await fixture.persistence.execute<{
          delivered_projection: string | Record<string, unknown> | null;
        }>(`
          SELECT delivered_projection
          FROM desired_projections
          WHERE entity_id = ?
            AND internal_id = ?
            AND target_system_id = ?
          ORDER BY source_external_id
        `, [
          fixture.entityId,
          'shared-delivered-identity',
          fixture.targetSystemId,
        ])).rows;
        expect(rows).toHaveLength(2);
        for (const row of rows) {
          expect(parseProjection(row.delivered_projection!)).toEqual({
            version: 1,
            state: 'delivered',
          });
        }
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'replaces both sides of a conflicting active mapping on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      try {
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-2',
          systemId: fixture.sourceSystemId,
          externalId: 'conflicting-source',
        });
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-1',
          systemId: fixture.sourceSystemId,
          externalId: 'conflicting-source',
        });

        await expect(fixture.identity.resolveTargetMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-1',
          targetSystemId: fixture.sourceSystemId,
        })).resolves.toBe('conflicting-source');
        await expect(fixture.identity.resolveTargetMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-2',
          targetSystemId: fixture.sourceSystemId,
        })).resolves.toBeUndefined();
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'archives and reactivates mapping by canonical identity on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      try {
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-1',
          systemId: fixture.sourceSystemId,
          externalId: 'source-reactivation',
        });
        await fixture.identity.archiveMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-1',
          systemId: fixture.sourceSystemId,
        });
        await expect(fixture.identity.resolveTargetMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-1',
          targetSystemId: fixture.sourceSystemId,
        })).resolves.toBeUndefined();
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-1',
          systemId: fixture.sourceSystemId,
          externalId: 'source-reactivation',
        });

        await expect(fixture.identity.resolveTargetMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-1',
          targetSystemId: fixture.sourceSystemId,
        })).resolves.toBe('source-reactivation');
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'archives mapping by external identity on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      try {
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-external-archive',
          systemId: fixture.sourceSystemId,
          externalId: 'source-external-archive',
        });
        await fixture.identity.archiveMappingByExternalId({
          entityId: fixture.entityId,
          systemId: fixture.sourceSystemId,
          externalId: 'source-external-archive',
        });

        await expect(fixture.identity.resolveTargetMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-external-archive',
          targetSystemId: fixture.sourceSystemId,
        })).resolves.toBeUndefined();
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'rolls back replacement when archival fails on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      let removeFailure: (() => Promise<void>) | undefined;
      try {
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-archive-failure',
          systemId: fixture.targetSystemId,
          externalId: 'before-archive-failure',
        });
        removeFailure = await installMappingFailureTrigger(
          testCase,
          fixture.persistence,
          'archive',
          'before-archive-failure',
        );

        await expect(fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-archive-failure',
          systemId: fixture.targetSystemId,
          externalId: 'after-archive-failure',
        })).rejects.toThrow();

        await expect(fixture.identity.resolveTargetMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-archive-failure',
          targetSystemId: fixture.targetSystemId,
        })).resolves.toBe('before-archive-failure');
        await expect(fixture.identity.resolveCanonicalIdentity({
          entityId: fixture.entityId,
          systemId: fixture.targetSystemId,
          externalId: 'after-archive-failure',
        })).resolves.toBeUndefined();
      } finally {
        try {
          await removeFailure?.();
        } finally {
          await fixture.close();
        }
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'rolls mapping replacement back with the caller transaction on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      try {
        await expect(fixture.persistence.transaction(async (transaction) => {
          await getAsyncEngineIdentityState(transaction).replaceMapping({
            entityId: fixture.entityId,
            internalId: 'canonical-caller-transaction',
            systemId: fixture.targetSystemId,
            externalId: 'caller-transaction-target',
          });
          throw new Error('rollback caller transaction');
        })).rejects.toThrow('rollback caller transaction');

        await expect(fixture.identity.resolveTargetMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-caller-transaction',
          targetSystemId: fixture.targetSystemId,
        })).resolves.toBeUndefined();
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'rolls mapping replacement back with the Sync transaction on $driver',
    async (testCase) => {
      const contribution = defineSyncPersistenceContribution({
        kind: 'APPLY_SYNC_RECONCILIATION_CONTRIBUTION',
        name: 'mapping-policy',
        inputSchema: z.object({
          reconciliationRunId: z.string(),
          sourcePollingRunId: z.string(),
          dependencies: z.object({
            sourceSystemId: z.string(),
            targetSystemId: z.string(),
            entityId: z.string(),
            internalId: z.string(),
            externalId: z.string(),
          }),
        }),
        outcomeSchema: z.object({
          state: z.literal('SUCCESS'),
          invariant: z.object({ mapped: z.literal(true) }),
        }),
        plan: (input) => ({
          beginReconciliation: {
            reconciliationRunId: input.reconciliationRunId,
            sourcePollingRunId: input.sourcePollingRunId,
            sourceSystemId: input.dependencies.sourceSystemId,
            targetSystemId: input.dependencies.targetSystemId,
            entityId: input.dependencies.entityId,
          },
        }),
        contribute: function* (input) {
          yield {
            effect: 'replaceMapping',
            entityId: input.dependencies.entityId,
            internalId: input.dependencies.internalId,
            systemId: input.dependencies.targetSystemId,
            externalId: input.dependencies.externalId,
          };
          return {
            state: 'SUCCESS',
            invariant: { mapped: true },
          };
        },
        verify: () => undefined,
      });
      const fixture = await openIdentityFixture(testCase, {
        contributions: [contribution],
      });
      let removeFailure: (() => Promise<void>) | undefined;
      try {
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-sync-transaction',
          systemId: fixture.targetSystemId,
          externalId: 'sync-before-failure',
        });
        removeFailure = await installMappingFailureTrigger(
          testCase,
          fixture.persistence,
          'archive',
          'sync-before-failure',
        );
        await fixture.persistence.sync.acquirePolling({
          pollingRunId: 'sync-mapping-poll',
          system: {
            id: fixture.sourceSystemId,
            name: fixture.sourceSystemId,
            connectionType: 'api',
          },
          entity: {
            id: fixture.entityId,
            name: fixture.entityId,
            schema: {},
          },
          syncRunId: 'sync-mapping-run',
          failureName: 'Sync mapping polling failed',
          emptySnapshotMessage: 'Sync mapping polling was empty',
          allowEmptySnapshot: true,
          loadRecords: async () => [],
        });

        await expect(
          fixture.persistence.sync.applyReconciliationContribution(
            contribution.name,
            'sync-mapping-occurrence',
            {
              reconciliationRunId: 'sync-mapping-occurrence',
              sourcePollingRunId: 'sync-mapping-poll',
              dependencies: {
                sourceSystemId: fixture.sourceSystemId,
                targetSystemId: fixture.targetSystemId,
                entityId: fixture.entityId,
                internalId: 'canonical-sync-transaction',
                externalId: 'sync-after-failure',
              },
            },
          ),
        ).rejects.toThrow();

        await expect(fixture.identity.resolveTargetMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-sync-transaction',
          targetSystemId: fixture.targetSystemId,
        })).resolves.toBe('sync-before-failure');
        await expect(fixture.identity.resolveCanonicalIdentity({
          entityId: fixture.entityId,
          systemId: fixture.targetSystemId,
          externalId: 'sync-after-failure',
        })).resolves.toBeUndefined();
      } finally {
        try {
          await removeFailure?.();
        } finally {
          await fixture.close();
        }
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'rolls back replacement when new mapping insertion fails on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      let removeFailure: (() => Promise<void>) | undefined;
      try {
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-rollback',
          systemId: fixture.targetSystemId,
          externalId: 'before-failure',
        });
        removeFailure = await installMappingFailureTrigger(
          testCase,
          fixture.persistence,
          'insert',
          'replacement-failure',
        );

        await expect(fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-rollback',
          systemId: fixture.targetSystemId,
          externalId: 'replacement-failure',
        })).rejects.toThrow();

        await expect(fixture.identity.resolveTargetMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-rollback',
          targetSystemId: fixture.targetSystemId,
        })).resolves.toBe('before-failure');
        await expect(fixture.identity.resolveCanonicalIdentity({
          entityId: fixture.entityId,
          systemId: fixture.targetSystemId,
          externalId: 'replacement-failure',
        })).resolves.toBeUndefined();
      } finally {
        try {
          await removeFailure?.();
        } finally {
          await fixture.close();
        }
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'rolls back replacement when inactive reactivation fails on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      let removeFailure: (() => Promise<void>) | undefined;
      try {
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-reactivation',
          systemId: fixture.targetSystemId,
          externalId: 'reactivation-target',
        });
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-reactivation',
          systemId: fixture.targetSystemId,
          externalId: 'intermediate-target',
        });
        removeFailure = await installMappingFailureTrigger(
          testCase,
          fixture.persistence,
          'reactivate',
          'reactivation-target',
        );

        await expect(fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-reactivation',
          systemId: fixture.targetSystemId,
          externalId: 'reactivation-target',
        })).rejects.toThrow();

        await expect(fixture.identity.resolveTargetMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-reactivation',
          targetSystemId: fixture.targetSystemId,
        })).resolves.toBe('intermediate-target');
        await expect(fixture.identity.resolveCanonicalIdentity({
          entityId: fixture.entityId,
          systemId: fixture.targetSystemId,
          externalId: 'reactivation-target',
        })).resolves.toBeUndefined();
      } finally {
        try {
          await removeFailure?.();
        } finally {
          await fixture.close();
        }
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'keeps one active mapping after concurrent replacement on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      try {
        const replacements = await Promise.allSettled([
          fixture.identity.replaceMapping({
            entityId: fixture.entityId,
            internalId: 'canonical-concurrent',
            systemId: fixture.targetSystemId,
            externalId: 'concurrent-target-a',
          }),
          fixture.identity.replaceMapping({
            entityId: fixture.entityId,
            internalId: 'canonical-concurrent',
            systemId: fixture.targetSystemId,
            externalId: 'concurrent-target-b',
          }),
        ]);
        expect(replacements.some(({ status }) =>
          status === 'fulfilled'
        )).toBe(true);

        const target = await fixture.identity.resolveTargetMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-concurrent',
          targetSystemId: fixture.targetSystemId,
        });
        expect([
          'concurrent-target-a',
          'concurrent-target-b',
        ]).toContain(target);
        await expect(fixture.identity.resolveCanonicalIdentity({
          entityId: fixture.entityId,
          systemId: fixture.targetSystemId,
          externalId: target === 'concurrent-target-a'
            ? 'concurrent-target-b'
            : 'concurrent-target-a',
        })).resolves.toBeUndefined();
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'preserves Delivered Projection state for desired-only updates on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      try {
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-projection',
          systemId: fixture.targetSystemId,
          externalId: 'projection-target',
        });
        await fixture.identity.updateDesiredProjection({
          entityId: fixture.entityId,
          internalId: 'canonical-projection',
          sourceSystemId: fixture.sourceSystemId,
          sourceExternalId: 'projection-source',
          targetSystemId: fixture.targetSystemId,
          projection: { version: 1, state: 'desired' },
          sourcePresent: true,
          pollingRunId: 'projection-poll-1',
          desireGeneration: 1,
        });
        await fixture.identity.recordDeliveredProjection({
          entityId: fixture.entityId,
          internalId: 'canonical-projection',
          targetSystemId: fixture.targetSystemId,
          projection: { version: 1, state: 'delivered' },
        });
        const before = (await fixture.persistence.execute<{
          delivered_projection: string | Record<string, unknown> | null;
          delivered_at: string | Date | null;
        }>(`
          SELECT delivered_projection, delivered_at
          FROM desired_projections
          WHERE entity_id = ?
            AND internal_id = ?
            AND target_system_id = ?
        `, [
          fixture.entityId,
          'canonical-projection',
          fixture.targetSystemId,
        ])).rows[0];
        expect(before).toBeDefined();
        expect(before!.delivered_projection).not.toBeNull();
        expect(before!.delivered_at).not.toBeNull();

        await fixture.identity.updateDesiredProjection({
          entityId: fixture.entityId,
          internalId: 'canonical-projection',
          sourceSystemId: fixture.sourceSystemId,
          sourceExternalId: 'projection-source',
          targetSystemId: fixture.targetSystemId,
          projection: { version: 2, state: 'desired-only' },
          sourcePresent: true,
          pollingRunId: 'projection-poll-2',
          sourceVersionKind: 'integer',
          sourceVersion: '2',
          desireGeneration: 2,
        });
        const preserved = (await fixture.persistence.execute<{
          projection: string | Record<string, unknown>;
          delivered_projection: string | Record<string, unknown> | null;
          delivered_at: string | Date | null;
          source_system_id: string;
          source_external_id: string;
          target_system_id: string;
          source_present: number | boolean;
          polling_run_id: string;
          source_version_kind: string | null;
          source_version: string | null;
          desire_generation: number;
        }>(`
          SELECT
            projection, delivered_projection, delivered_at,
            source_system_id, source_external_id, target_system_id,
            source_present, polling_run_id, source_version_kind,
            source_version, desire_generation
          FROM desired_projections
          WHERE entity_id = ?
            AND internal_id = ?
            AND target_system_id = ?
        `, [
          fixture.entityId,
          'canonical-projection',
          fixture.targetSystemId,
        ])).rows[0];
        expect(preserved).toBeDefined();
        expect(parseProjection(preserved!.projection)).toEqual({
          version: 2,
          state: 'desired-only',
        });
        expect(parseProjection(preserved!.delivered_projection!)).toEqual({
          version: 1,
          state: 'delivered',
        });
        expect(preserved!.delivered_at).not.toBeNull();
        expect(timestampValue(preserved!.delivered_at!)).toBe(
          timestampValue(before!.delivered_at!),
        );
        expect(preserved).toMatchObject({
          source_system_id: fixture.sourceSystemId,
          source_external_id: 'projection-source',
          target_system_id: fixture.targetSystemId,
          polling_run_id: 'projection-poll-2',
          source_version_kind: 'integer',
          source_version: '2',
          desire_generation: 2,
        });
        expect(
          preserved!.source_present === true ||
            preserved!.source_present === 1,
        ).toBe(true);
        await expect(fixture.identity.loadMappedTargetState({
          entityId: fixture.entityId,
          internalId: 'canonical-projection',
          targetSystemId: fixture.targetSystemId,
        })).resolves.toEqual({
          externalId: 'projection-target',
          deliveredProjection: { version: 1, state: 'delivered' },
        });
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'routes reconciliation Desired Projection updates through Engine policy on $driver',
    async (testCase) => {
      let command:
        | {
            readonly entityId: string;
            readonly desired: ReconciliationDesiredProjection;
          }
        | undefined;
      const contribution = defineSyncPersistenceContribution({
        kind: 'APPLY_SYNC_RECONCILIATION_CONTRIBUTION',
        name: 'projection-policy',
        inputSchema: z.object({
          reconciliationRunId: z.string(),
          sourcePollingRunId: z.string(),
          dependencies: z.object({
            sourceSystemId: z.string(),
            targetSystemId: z.string(),
            entityId: z.string(),
          }),
        }),
        outcomeSchema: z.object({
          state: z.literal('SUCCESS'),
          invariant: z.object({ updated: z.literal(true) }),
        }),
        plan: (input) => ({
          beginReconciliation: {
            reconciliationRunId: input.reconciliationRunId,
            sourceSystemId: input.dependencies.sourceSystemId,
            targetSystemId: input.dependencies.targetSystemId,
            entityId: input.dependencies.entityId,
          },
        }),
        contribute: function* () {
          if (command === undefined) {
            throw new Error('Projection policy command is not configured');
          }
          yield {
            effect: 'upsertDesiredProjection',
            entityId: command.entityId,
            desired: command.desired,
          };
          return {
            state: 'SUCCESS',
            invariant: { updated: true },
          };
        },
        verify: () => undefined,
      });
      const fixture = await openIdentityFixture(testCase, {
        contributions: [contribution],
      });
      try {
        await fixture.identity.updateDesiredProjection({
          entityId: fixture.entityId,
          internalId: 'reconciliation-projection',
          sourceSystemId: fixture.sourceSystemId,
          sourceExternalId: 'reconciliation-source',
          targetSystemId: fixture.targetSystemId,
          projection: { version: 1 },
          sourcePresent: true,
          pollingRunId: 'reconciliation-poll-1',
          desireGeneration: 1,
        });
        await fixture.identity.recordDeliveredProjection({
          entityId: fixture.entityId,
          internalId: 'reconciliation-projection',
          targetSystemId: fixture.targetSystemId,
          projection: { version: 1, delivered: true },
        });
        command = {
          entityId: fixture.entityId,
          desired: {
            log: {
              id: randomUUID(),
              system_id: fixture.sourceSystemId,
              external_id: 'reconciliation-source',
              identifier: null,
              payload: '{}',
              transfer_projection: JSON.stringify({ version: 2 }),
              polling_run_id: 'reconciliation-poll-2',
            },
            internalId: 'reconciliation-projection',
            targetSystemId: fixture.targetSystemId,
            projection: { version: 2 },
            sourcePresent: true,
          },
        };
        await fixture.persistence.sync.acquirePolling({
          pollingRunId: 'reconciliation-projection-poll',
          system: {
            id: fixture.sourceSystemId,
            name: fixture.sourceSystemId,
            connectionType: 'api',
          },
          entity: {
            id: fixture.entityId,
            name: fixture.entityId,
            schema: {},
          },
          syncRunId: 'reconciliation-projection-sync',
          failureName: 'Projection polling failed',
          emptySnapshotMessage: 'Projection polling was empty',
          allowEmptySnapshot: true,
          loadRecords: async () => [],
        });

        await fixture.persistence.sync.applyReconciliationContribution(
          contribution.name,
          'reconciliation-projection-occurrence',
          {
            reconciliationRunId: 'reconciliation-projection-occurrence',
            sourcePollingRunId: 'reconciliation-projection-poll',
            dependencies: {
              sourceSystemId: fixture.sourceSystemId,
              targetSystemId: fixture.targetSystemId,
              entityId: fixture.entityId,
            },
          },
        );

        const row = (await fixture.persistence.execute<{
          projection: string | Record<string, unknown>;
          delivered_projection: string | Record<string, unknown> | null;
          delivered_at: string | Date | null;
          polling_run_id: string;
        }>(`
          SELECT
            projection, delivered_projection, delivered_at, polling_run_id
          FROM desired_projections
          WHERE entity_id = ?
            AND internal_id = ?
            AND target_system_id = ?
        `, [
          fixture.entityId,
          'reconciliation-projection',
          fixture.targetSystemId,
        ])).rows[0];
        expect(row).toBeDefined();
        expect(parseProjection(row!.projection)).toEqual({ version: 2 });
        expect(parseProjection(row!.delivered_projection!)).toEqual({
          version: 1,
          delivered: true,
        });
        expect(row!.delivered_at).not.toBeNull();
        expect(row!.polling_run_id).toBe('reconciliation-poll-2');
      } finally {
        await fixture.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'refreshes Delivered Projection state for supplied delivery on $driver',
    async (testCase) => {
      const fixture = await openIdentityFixture(testCase);
      try {
        await fixture.identity.replaceMapping({
          entityId: fixture.entityId,
          internalId: 'canonical-delivery-refresh',
          systemId: fixture.targetSystemId,
          externalId: 'projection-refresh-target',
        });
        await fixture.identity.updateDesiredProjection({
          entityId: fixture.entityId,
          internalId: 'canonical-delivery-refresh',
          sourceSystemId: fixture.sourceSystemId,
          sourceExternalId: 'projection-source',
          targetSystemId: fixture.targetSystemId,
          projection: { version: 2, state: 'previous-desired' },
          sourcePresent: true,
          pollingRunId: 'projection-poll-previous',
          desireGeneration: 2,
        });
        await fixture.identity.recordDeliveredProjection({
          entityId: fixture.entityId,
          internalId: 'canonical-delivery-refresh',
          targetSystemId: fixture.targetSystemId,
          projection: { version: 2, state: 'previous-delivered' },
        });
        await fixture.persistence.execute(`
          UPDATE desired_projections
          SET delivered_at = ?
          WHERE entity_id = ?
            AND internal_id = ?
            AND target_system_id = ?
        `, [
          '2000-01-01 00:00:00',
          fixture.entityId,
          'canonical-delivery-refresh',
          fixture.targetSystemId,
        ]);

        await fixture.identity.updateDesiredProjection({
          entityId: fixture.entityId,
          internalId: 'canonical-delivery-refresh',
          sourceSystemId: fixture.sourceSystemId,
          sourceExternalId: 'projection-source',
          targetSystemId: fixture.targetSystemId,
          projection: { version: 3, state: 'desired-delivered' },
          sourcePresent: true,
          pollingRunId: 'projection-poll-3',
          desireGeneration: 3,
          deliveredProjection: {
            version: 3,
            state: 'delivered-refresh',
          },
        });
        const refreshed = (await fixture.persistence.execute<{
          projection: string | Record<string, unknown>;
          delivered_projection: string | Record<string, unknown> | null;
          delivered_at: string | Date | null;
        }>(`
          SELECT projection, delivered_projection, delivered_at
          FROM desired_projections
          WHERE entity_id = ?
            AND internal_id = ?
            AND target_system_id = ?
        `, [
          fixture.entityId,
          'canonical-delivery-refresh',
          fixture.targetSystemId,
        ])).rows[0];
        expect(refreshed).toBeDefined();
        expect(parseProjection(refreshed!.projection)).toEqual({
          version: 3,
          state: 'desired-delivered',
        });
        expect(parseProjection(refreshed!.delivered_projection!)).toEqual({
          version: 3,
          state: 'delivered-refresh',
        });
        expect(timestampValue(refreshed!.delivered_at!)).toBeGreaterThan(
          new Date('2000-01-01T00:00:00.000Z').getTime(),
        );
        await expect(fixture.identity.loadMappedTargetState({
          entityId: fixture.entityId,
          internalId: 'canonical-delivery-refresh',
          targetSystemId: fixture.targetSystemId,
        })).resolves.toEqual({
          externalId: 'projection-refresh-target',
          deliveredProjection: {
            version: 3,
            state: 'delivered-refresh',
          },
        });
      } finally {
        await fixture.close();
      }
    },
  );
});
