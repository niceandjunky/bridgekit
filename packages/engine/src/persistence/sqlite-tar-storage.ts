// SPDX-License-Identifier: Apache-2.0
import type { DesireActionIdentity } from '../contracts/desire-generation.js';
import type {
  PersistenceStatement,
  TarPersistence,
} from './app-persistence-contract.js';
import { SqliteTarRepository } from './sqlite-tar-repository.js';
import {
  parseSyncStorageJsonObject,
  runSyncStorageOperation,
  syncStorageMutationOutcome,
  syncStorageSnapshot,
  type SyncStorageTarMaterializationCapabilities,
} from './sync-storage-capabilities.js';

interface SqliteTarDatabase {
  prepare(sql: string): PersistenceStatement;
}

export interface SqliteTarStorage {
  readonly tar: TarPersistence;
  readonly syncTarMaterialization: SyncStorageTarMaterializationCapabilities;
  claimWebhookDeduplication(
    sourceSystem: string,
    sourceId: string,
    expiresBefore: string,
  ): boolean;
  linkActionToDesire(identity: DesireActionIdentity): void;
  linkActionToCurrentDesire(
    transactionId: string,
    actionIndex: number,
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): boolean;
  isActionEligibleForDelivery(actionId: string): boolean;
}

export function createSqliteTarStorage(
  database: SqliteTarDatabase,
): SqliteTarStorage {
  const tar = new SqliteTarRepository(database);

  const linkActionToDesire = (identity: DesireActionIdentity): void => {
    const linked = database.prepare(`
      UPDATE actions
      SET
        desire_entity_id = ?,
        desire_internal_id = ?,
        desire_source_system_id = ?,
        desire_source_external_id = ?,
        desire_target_system_id = ?,
        desire_generation = ?
      WHERE transaction_id = ?
        AND action_index = ?
    `).run(
      identity.entityId,
      identity.internalId,
      identity.sourceSystemId,
      identity.sourceExternalId,
      identity.targetSystemId,
      identity.generation,
      identity.transactionId,
      identity.actionIndex,
    );
    if (linked.changes !== 1) {
      throw new Error(
        `Action ${identity.transactionId}#${identity.actionIndex} was not found`,
      );
    }
  };

  const linkActionToCurrentDesire = (
    transactionId: string,
    actionIndex: number,
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): boolean => {
    const current = database.prepare(`
      SELECT source_system_id, source_external_id, generation
      FROM desire_observations
      WHERE entity_id = ?
        AND internal_id = ?
        AND target_system_id = ?
      ORDER BY generation DESC
      LIMIT 1
    `).get(entityId, internalId, targetSystemId) as {
      source_system_id: string;
      source_external_id: string;
      generation: number;
    } | undefined;
    if (current === undefined) return false;
    linkActionToDesire({
      transactionId,
      actionIndex,
      entityId,
      internalId,
      sourceSystemId: current.source_system_id,
      sourceExternalId: current.source_external_id,
      targetSystemId,
      generation: current.generation,
    });
    return true;
  };

  const isActionEligibleForDelivery = (actionId: string): boolean => {
    const action = database.prepare(`
      SELECT
        desire_entity_id, desire_source_system_id,
        desire_source_external_id, desire_target_system_id,
        desire_generation, status, delivery_phase
      FROM actions
      WHERE id = ?
    `).get(actionId) as {
      desire_entity_id: string | null;
      desire_source_system_id: string | null;
      desire_source_external_id: string | null;
      desire_target_system_id: string | null;
      desire_generation: number | null;
      status: string;
      delivery_phase: 'DELIVERY' | 'MAPPING_PERSISTENCE';
    } | undefined;
    if (
      action === undefined ||
      action.desire_entity_id === null ||
      action.desire_source_system_id === null ||
      action.desire_source_external_id === null ||
      action.desire_target_system_id === null ||
      action.desire_generation === null
    ) {
      return action !== undefined;
    }
    const current = database.prepare(`
      SELECT generation
      FROM desire_observations
      WHERE entity_id = ?
        AND source_system_id = ?
        AND source_external_id = ?
        AND target_system_id = ?
    `).get(
      action.desire_entity_id,
      action.desire_source_system_id,
      action.desire_source_external_id,
      action.desire_target_system_id,
    ) as { generation: number } | undefined;
    if (current !== undefined && current.generation !== action.desire_generation) {
      if (action.status === 'PROCESSING') return true;
      if (action.delivery_phase === 'MAPPING_PERSISTENCE') return true;
      const latest = database.prepare(`
        SELECT ambiguous
        FROM action_delivery_attempts
        WHERE action_id = ?
        ORDER BY attempt_number DESC, rowid DESC
        LIMIT 1
      `).get(actionId) as { ambiguous: number } | undefined;
      return latest?.ambiguous === 1;
    }
    const blocking = database.prepare(`
      SELECT 1
      FROM actions
      WHERE desire_entity_id = ?
        AND desire_source_system_id = ?
        AND desire_source_external_id = ?
        AND desire_target_system_id = ?
        AND desire_generation < ?
        AND status IN ('PENDING', 'PROCESSING')
      LIMIT 1
    `).get(
      action.desire_entity_id,
      action.desire_source_system_id,
      action.desire_source_external_id,
      action.desire_target_system_id,
      action.desire_generation,
    );
    return blocking === undefined;
  };

  const syncTarMaterialization: SyncStorageTarMaterializationCapabilities = {
    isActionEligibleForDelivery: ({ actionId }) =>
      runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncTarMaterialization',
          name: 'isActionEligibleForDelivery',
        },
        execute: () => isActionEligibleForDelivery(actionId),
      }),
    loadDelivery: ({ transactionId }) =>
      runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncTarMaterialization',
          name: 'loadDelivery',
        },
        execute: () => {
          const actions = database.prepare(`
            SELECT COUNT(*) AS total,
                   SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END)
                     AS success,
                   SUM(CASE WHEN status = 'FAILED'
                            THEN 1 ELSE 0 END) AS failed,
                   MAX(CASE WHEN status = 'FAILED'
                            THEN delivery_error END) AS delivery_error
            FROM actions
            WHERE transaction_id = ?
          `).get(transactionId) as {
            total: number;
            success: number | null;
            failed: number | null;
            delivery_error: string | null;
          };
          const trigger = database.prepare(`
            SELECT triggers.status AS trigger_status,
                   SUM(CASE WHEN actions.status IN ('PENDING', 'PROCESSING')
                            THEN 1 ELSE 0 END) AS pending
            FROM triggers
            LEFT JOIN actions ON actions.transaction_id = triggers.id
            WHERE triggers.id = ?
            GROUP BY triggers.id
          `).get(transactionId) as {
            trigger_status: string;
            pending: number | null;
          } | undefined;
          return {
            actionCount: actions.total,
            successCount: actions.success ?? 0,
            failedCount: actions.failed ?? 0,
            triggerStatus: trigger?.trigger_status,
            pendingCount: trigger?.pending ?? 0,
            deliveryError: actions.delivery_error,
          };
        },
      }),
    updateTriggerDeliveryStatus: ({ transactionId, status }) =>
      runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncTarMaterialization',
          name: 'updateTriggerDeliveryStatus',
        },
        execute: (operation) => syncStorageMutationOutcome({
          operation,
          affectedRows: database.prepare(`
            UPDATE triggers SET status = ? WHERE id = ?
          `).run(status, transactionId).changes,
          expectedRows: 1,
        }),
      }),
    load: ({ transactionId }) => runSyncStorageOperation({
      operation: {
        dialect: 'sqlite',
        capability: 'syncTarMaterialization',
        name: 'load',
      },
      execute: () => {
        const row = database.prepare(`
          SELECT id, status, raw_payload
          FROM triggers
          WHERE id = ?
        `).get(transactionId) as {
          id: string;
          status: string;
          raw_payload: string;
        } | undefined;
        return syncStorageSnapshot(row === undefined ? undefined : {
          transactionId: row.id,
          status: row.status,
          rawPayload: parseSyncStorageJsonObject(
            row.raw_payload,
            'Sync TAR raw payload',
          ),
        });
      },
    }),
    complete: ({ transactionId }) => runSyncStorageOperation({
      operation: {
        dialect: 'sqlite',
        capability: 'syncTarMaterialization',
        name: 'complete',
      },
      conflictOnKnownDuplicate: true,
      execute: (storageOperation) => syncStorageMutationOutcome({
        operation: storageOperation,
        affectedRows: database.prepare(`
          UPDATE triggers
          SET status = 'processed'
          WHERE id = ?
        `).run(transactionId).changes,
        expectedRows: 1,
      }),
    }),
    materializeTrigger: (effect) => runSyncStorageOperation({
      operation: {
        dialect: 'sqlite',
        capability: 'syncTarMaterialization',
        name: 'materializeTrigger',
      },
      execute: (storageOperation) => {
        const serializedPayload = JSON.stringify(effect.rawPayload);
        const result = effect.status === 'pending'
          ? database.prepare(`
              INSERT INTO triggers (
                id, source_system, event_type, source_id, raw_payload,
                status
              ) VALUES (?, ?, ?, ?, ?, 'pending')
              ON CONFLICT(id) DO UPDATE SET
                raw_payload = excluded.raw_payload
            `).run(
              effect.transactionId,
              effect.sourceSystem,
              effect.eventType,
              effect.sourceId,
              serializedPayload,
            )
          : database.prepare(`
              INSERT INTO triggers (
                id, source_system, event_type, source_id, raw_payload,
                status
              ) VALUES (?, ?, ?, ?, ?, 'processed')
              ON CONFLICT(id) DO UPDATE SET
                source_system = excluded.source_system,
                event_type = excluded.event_type,
                source_id = excluded.source_id,
                raw_payload = excluded.raw_payload,
                status = 'processed'
            `).run(
              effect.transactionId,
              effect.sourceSystem,
              effect.eventType,
              effect.sourceId,
              serializedPayload,
            );
        return syncStorageMutationOutcome({
          operation: storageOperation,
          affectedRows: result.changes,
          expectedRows: 1,
        });
      },
    }),
    updateTriggerPayload: (effect) => runSyncStorageOperation({
      operation: {
        dialect: 'sqlite',
        capability: 'syncTarMaterialization',
        name: 'updateTriggerPayload',
      },
      execute: (storageOperation) => syncStorageMutationOutcome({
        operation: storageOperation,
        affectedRows: database.prepare(`
          UPDATE triggers
          SET raw_payload = ?
          WHERE id = ? AND status = 'pending'
        `).run(JSON.stringify(effect.rawPayload), effect.transactionId).changes,
        expectedRows: 1,
        zero: 'CONFLICT',
      }),
    }),
    materializeAction: ({ transactionId, actionIndex, action }) =>
      runSyncStorageOperation({
        operation: {
          dialect: 'sqlite',
          capability: 'syncTarMaterialization',
          name: 'materializeAction',
        },
        execute: () => tar.logAction(
          transactionId,
          actionIndex,
          action.targetSystem,
          action.transformedPayload,
          action.operation,
          action.targetId,
          action.mappingIntent,
          action.dependencyActionIndexes,
        ),
      }),
    linkActionToDesire: (identity) => runSyncStorageOperation({
      operation: {
        dialect: 'sqlite',
        capability: 'syncTarMaterialization',
        name: 'linkActionToDesire',
      },
      execute: () => {
        linkActionToDesire(identity);
        return { kind: 'APPLIED', affectedRows: 1 } as const;
      },
    }),
    linkActionToCurrentDesire: (effect) => runSyncStorageOperation({
      operation: {
        dialect: 'sqlite',
        capability: 'syncTarMaterialization',
        name: 'linkActionToCurrentDesire',
      },
      execute: () => {
        const linked = linkActionToCurrentDesire(
          effect.transactionId,
          effect.actionIndex,
          effect.entityId,
          effect.internalId,
          effect.targetSystemId,
        );
        return linked
          ? { kind: 'APPLIED', affectedRows: 1 } as const
          : { kind: 'NO_CHANGE', affectedRows: 0 } as const;
      },
    }),
    resetDeliveryError: (effect) => runSyncStorageOperation({
      operation: {
        dialect: 'sqlite',
        capability: 'syncTarMaterialization',
        name: 'resetDeliveryError',
      },
      execute: (storageOperation) => syncStorageMutationOutcome({
        operation: storageOperation,
        affectedRows: database.prepare(`
          UPDATE sync_bootstrap_runs
          SET delivery_status = ?, delivery_error = NULL
          WHERE id = ?
        `).run(
          effect.deliveryStatus,
          effect.transactionId,
        ).changes,
        expectedRows: 1,
      }),
    }),
  };

  return {
    tar,
    syncTarMaterialization,
    claimWebhookDeduplication(
      sourceSystem: string,
      sourceId: string,
      expiresBefore: string,
    ): boolean {
      const result = database.prepare(`
        INSERT INTO dedup_cache (source_system, source_id, seen_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(source_system, source_id) DO UPDATE
        SET seen_at = CURRENT_TIMESTAMP
        WHERE julianday(dedup_cache.seen_at) <= julianday(?)
      `).run(sourceSystem, sourceId, expiresBefore);
      return result.changes === 1;
    },
    linkActionToDesire,
    linkActionToCurrentDesire,
    isActionEligibleForDelivery,
  };
}
