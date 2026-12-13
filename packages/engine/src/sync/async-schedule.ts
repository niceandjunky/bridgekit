// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import type {
  AsyncEntityPersistenceDatabase,
} from '../contracts/entity-persistence.js';
import type {
  AsyncAppPersistence,
  AsyncAppPersistenceTransaction,
} from '../persistence/app-persistence-contract.js';
import {
  syncScheduleDefinitionSchema,
  type SyncClaimProcessResult,
  type SyncRunClaim,
  type SyncScheduleAdvancementOptions,
  type SyncScheduleAdvancementOutcome,
  type SyncScheduleDefinition,
  type SyncScheduleRegistration,
} from '../contracts/sync-schedule.js';
import { errorCategory } from '../error-category.js';
import {
  advanceSyncSchedule,
  claimSyncSchedule,
  resumeSyncScheduleClaim,
  type SyncScheduleAdvancementAdapter,
  type SyncScheduleClaimAdapter,
} from './schedule-advancement.js';
import { nextOccurrence } from './schedule-recurrence.js';
import {
  executeAsyncEngineSyncScheduleBootstrapTransition,
  planEngineSyncOccurrenceIdentity,
} from '../persistence/engine-sync-schedule-transition.js';
import {
  getSelectedSyncStorageCapabilities,
  type SyncOccurrenceStorageSnapshot,
  type SyncScheduleStorageSnapshot,
} from '../persistence/sync-storage-capabilities.js';

type AsyncPersistenceOperation =
  AsyncAppPersistenceTransaction & AsyncEntityPersistenceDatabase;

interface ScheduleClaimOptions {
  owner: string;
  now?: Date;
  leaseDurationMs?: number;
}

export class AsyncSyncScheduleService {
  public constructor(private readonly database: AsyncAppPersistence) {}

  public async register(
    input: SyncScheduleDefinition,
    now = new Date(),
  ): Promise<SyncScheduleRegistration> {
    const definition = syncScheduleDefinitionSchema.parse(input);
    this.assertTimeZone(definition.timeZone);
    const nextDueAt = nextOccurrence(
      definition.recurrence,
      definition.timeZone,
      now,
    );
    const schedule = await this.database.transaction(async (transaction) => {
      await this.storage(transaction).schedule.register({
        processName: definition.processName,
        sourceSystem: definition.sourceSystem,
        eventType: definition.eventType,
        bootstrapPolicy: definition.bootstrapPolicy,
        recurrence: definition.recurrence,
        timeZone: definition.timeZone,
        enabled: definition.enabled,
        nextDueAt: nextDueAt.toISOString(),
      });
      return await executeAsyncEngineSyncScheduleBootstrapTransition({
        policy: definition.bootstrapPolicy,
      }, {
        latestBootstrapRunId: async () =>
          (await transaction.sync.getLatestBootstrapRun(
            definition.processName,
          ))?.id,
        createAwaitingBootstrap: async () => {
          const state = await this.loadScheduleStorage(
            transaction,
            definition.processName,
          );
          if (state === undefined) {
            throw new Error(
              `Failed to persist schedule ${definition.processName}`,
            );
          }
          await this.execute(transaction, `
            INSERT INTO sync_bootstrap_runs (
              id, process_name, source_system_id, sync_run_id, status,
              schedule_was_enabled
            ) VALUES (?, ?, ?, ?, 'AWAITING_START', ?)
          `, [
            randomUUID(),
            definition.processName,
            definition.sourceSystem,
            randomUUID(),
            Number(state.enabled),
          ]);
        },
        bootstrapRequired: () =>
          transaction.sync.isBootstrapRequired(definition.processName),
        applyBootstrapGate: async (bootstrapRequired) => {
          await this.storage(transaction).schedule.applyBootstrapGate({
            processName: definition.processName,
            required: bootstrapRequired,
          });
          return await this.loadSchedule(
            transaction,
            definition.processName,
          );
        },
      });
    });
    if (schedule === undefined) {
      throw new Error(`Failed to persist schedule ${definition.processName}`);
    }
    return schedule;
  }

  public async isBootstrapAwaitingStart(
    processName: string,
  ): Promise<boolean> {
    const run = await this.database.sync.getLatestBootstrapRun(processName);
    return run?.status === 'AWAITING_START';
  }

  public async advance(
    definition: SyncScheduleDefinition,
    options: SyncScheduleAdvancementOptions,
  ): Promise<SyncScheduleAdvancementOutcome> {
    return await advanceSyncSchedule(
      this.createAdvancementAdapter(),
      definition,
      options,
    );
  }

  private createAdvancementAdapter(): SyncScheduleAdvancementAdapter {
    return {
      register: (definition, now) => this.register(definition, now),
      loadSchedule: (processName) =>
        this.loadScheduleOrThrow(this.database, processName),
      isBootstrapRequired: (processName) =>
        this.requiresBootstrap(processName),
      loadActiveRun: async (runId, processName) => {
        const run = await this.loadRun(this.database, runId);
        if (run === undefined) {
          throw new Error(
            `Schedule ${processName} references missing run ${runId}`,
          );
        }
        return {
          id: run.syncRunId,
          phase: run.phase as SyncRunClaim['phase'],
          scheduledOccurrenceAt: run.scheduledOccurrenceAt,
          triggerId: run.triggerId,
        };
      },
      resumeActiveRun: (
        runId,
        owner,
        now,
        leaseExpiresAt,
        processName,
      ) => this.database.transaction((transaction) =>
        this.resumeActiveRun(
          transaction,
          runId,
          owner,
          now,
          leaseExpiresAt,
          processName,
        )),
      claimDue: (processName, owner, now, leaseDurationMs) =>
        this.claimDue(processName, {
          owner,
          now,
          leaseDurationMs,
        }),
      advanceToPolling: (runId, owner, now) =>
        this.advancePhase(runId, owner, 'POLLING', now),
      renewLease: (runId, owner, now, leaseDurationMs) =>
        this.renewLease(runId, owner, now, leaseDurationMs),
      completeClaim: (runId, owner, processing, now) =>
        this.completeClaim(runId, owner, processing, now),
      releaseForRetry: (runId, owner, error, now) =>
        this.releaseForRetry(runId, owner, error, now),
    };
  }

  private async claimDue(
    processName: string,
    options: ScheduleClaimOptions,
  ): Promise<SyncRunClaim | undefined> {
    const now = options.now ?? new Date();
    const leaseDurationMs = options.leaseDurationMs ?? 5 * 60_000;
    return await this.database.transaction(async (transaction) => {
      await this.storage(transaction).schedule.lock({ processName });
      return await claimSyncSchedule(
        this.createClaimAdapter(transaction),
        {
          processName,
          owner: options.owner,
          now,
          leaseDurationMs,
        },
      );
    });
  }

  private createClaimAdapter(
    database: AsyncPersistenceOperation,
  ): SyncScheduleClaimAdapter {
    return {
      loadSchedule: (processName) =>
        this.loadSchedule(database, processName),
      isBootstrapRequired: (processName) =>
        database.sync.isBootstrapRequired(processName),
      loadRun: async (runId, processName) => {
        const run = await this.loadRun(database, runId);
        if (run === undefined) {
          throw new Error(
            `Schedule ${processName} references missing run ${runId}`,
          );
        }
        return {
          phase: run.phase as SyncRunClaim['phase'],
          leaseOwner: run.leaseOwner,
          leaseExpiresAt: run.leaseExpiresAt,
        };
      },
      loadClaim: async (runId) => this.toClaim(
        await this.loadRunOrThrow(database, runId),
      ),
      claimExpiredRun: async (
        runId,
        owner,
        now,
        leaseExpiresAt,
        processName,
      ) => {
        const claimed = await this.storage(database).syncOccurrence.claim({
          syncRunId: runId,
          leaseOwner: owner,
          leaseExpiresAt,
          now: now.toISOString(),
        });
        if (claimed.kind === 'CONFLICT') {
          return false;
        }
        await this.storage(database).schedule.claimLease({
          processName,
          syncRunId: runId,
          leaseOwner: owner,
          leaseExpiresAt,
        });
        return true;
      },
      loadRunForOccurrence: async (
        processName,
        scheduledOccurrenceAt,
      ) => {
        const run = await this.loadRunForOccurrence(
          database,
          processName,
          scheduledOccurrenceAt,
        );
        return run === undefined
          ? undefined
          : { id: run.syncRunId, completedAt: run.completedAt };
      },
      createClaimedOccurrence: async (schedule, occurrence) =>
        this.toClaim(await this.persistOccurrence(database, schedule, {
          occurrenceAt: occurrence.occurrenceAt,
          sourceKind: 'schedule',
          owner: occurrence.owner,
          leaseExpiresAt: occurrence.leaseExpiresAt,
          nextDueAt: occurrence.nextDueAt,
        })),
      preserveOccurrence: async (processName, nextDueAt) => {
        await this.storage(database).schedule.preserveOccurrence({
          processName,
          nextDueAt,
        });
      },
      attachOccurrence: async (processName, runId) => {
        const run = await this.loadRunOrThrow(database, runId);
        await this.storage(database).schedule.attachOccurrence({
          processName,
          scheduledOccurrenceAt: run.scheduledOccurrenceAt,
          syncRunId: runId,
          leaseOwner: run.leaseOwner,
          leaseExpiresAt: run.leaseExpiresAt,
        });
      },
    };
  }

  private async resumeActiveRun(
    database: AsyncPersistenceOperation,
    runId: string,
    owner: string,
    now: Date,
    leaseExpiresAt: string,
    processName: string,
  ): Promise<SyncRunClaim | undefined> {
    return await resumeSyncScheduleClaim(
      this.createClaimAdapter(database),
      runId,
      owner,
      now,
      leaseExpiresAt,
      processName,
    );
  }

  private async renewLease(
    runId: string,
    owner: string,
    now: Date,
    leaseDurationMs: number,
  ): Promise<void> {
    await this.database.transaction(async (transaction) => {
      const leaseExpiresAt =
        new Date(now.getTime() + leaseDurationMs).toISOString();
      const renewed = await this.storage(transaction).syncOccurrence.renewLease({
        syncRunId: runId,
        leaseOwner: owner,
        leaseExpiresAt,
        now: now.toISOString(),
      });
      if (renewed.kind === 'CONFLICT') {
        throw new Error(`Cannot renew Sync Run ${runId} for owner ${owner}`);
      }
      const run = await this.loadRunOrThrow(transaction, runId);
      await this.storage(transaction).schedule.renewLease({
        processName: run.processName,
        syncRunId: runId,
        leaseOwner: owner,
        leaseExpiresAt,
      });
    });
  }

  private async advancePhase(
    runId: string,
    owner: string,
    phase: 'POLLING' | 'RECONCILING' | 'ACTIONS_READY',
    now: Date,
  ): Promise<SyncRunClaim> {
    await this.database.sync.advanceSyncProcess({
      syncRunId: runId,
      leaseOwner: owner,
      leaseFenceAt: now.toISOString(),
      phase,
    });
    return this.toClaim(
      await this.loadRunOrThrow(this.database, runId),
    );
  }

  private async completeClaim(
    runId: string,
    owner: string,
    processing: SyncClaimProcessResult,
    now: Date,
  ): Promise<void> {
    await this.database.sync.completeSyncClaim({
      syncRunId: runId,
      leaseOwner: owner,
      leaseFenceAt: now.toISOString(),
      pollingRunId: processing.pollingRunId,
      reconciliationRunId: randomUUID(),
      sourceSystemId: processing.reconciliation.sourceSystemId,
      targetSystemId: processing.reconciliation.targetSystemId,
      entityId: processing.reconciliation.entityId,
      result: {
        matchedCount: processing.reconciliation.matchedCount,
        unmappedCount: processing.reconciliation.unmappedCount,
        pendingManualReviewCount:
          processing.reconciliation.pendingManualReviewCount,
        status: processing.reconciliation.status,
        policySatisfied: processing.reconciliation.policySatisfied,
      },
    });
  }

  private async releaseForRetry(
    runId: string,
    owner: string,
    error: unknown,
    now: Date,
  ): Promise<boolean> {
    return await this.database.transaction(async (transaction) => {
      const released =
        await this.storage(transaction).syncOccurrence.release({
          syncRunId: runId,
          leaseOwner: owner,
          now: now.toISOString(),
          errorMessage: errorCategory(error),
        });
      if (released.kind === 'CONFLICT') return false;
      const run = await this.loadRunOrThrow(transaction, runId);
      await this.storage(transaction).schedule.releaseLease({
        processName: run.processName,
        syncRunId: runId,
        leaseOwner: owner,
      });
      return true;
    });
  }

  private async persistOccurrence(
    database: AsyncPersistenceOperation,
    schedule: SyncScheduleRegistration,
    occurrence: {
      occurrenceAt: string;
      sourceKind: 'schedule' | 'manual';
      owner?: string;
      leaseExpiresAt?: string;
      nextDueAt?: string;
    },
  ): Promise<SyncOccurrenceStorageSnapshot> {
    const identity = planEngineSyncOccurrenceIdentity({
      processName: schedule.processName,
      scheduledOccurrenceAt: occurrence.occurrenceAt,
      sourceKind: occurrence.sourceKind,
    });
    const existingRun = await this.loadRunForOccurrence(
      database,
      schedule.processName,
      occurrence.occurrenceAt,
    );
    if (existingRun !== undefined) {
      return existingRun;
    }
    const runId = randomUUID();
    const run = await this.storage(database).syncOccurrence.create({
      syncRunId: runId,
      triggerId: randomUUID(),
      processName: schedule.processName,
      scheduledOccurrenceAt: occurrence.occurrenceAt,
      sourceSystem: schedule.sourceSystem,
      eventType: schedule.eventType,
      sourceId: identity.sourceId,
      rawPayload: identity.rawPayload,
      idempotencyKey: `${runId}#trigger`,
      leaseOwner: occurrence.owner ?? null,
      leaseExpiresAt: occurrence.leaseExpiresAt ?? null,
    });
    await this.storage(database).schedule.attachOccurrence({
      processName: schedule.processName,
      scheduledOccurrenceAt: occurrence.occurrenceAt,
      syncRunId: runId,
      leaseOwner: occurrence.owner ?? null,
      leaseExpiresAt: occurrence.leaseExpiresAt ?? null,
      ...(occurrence.nextDueAt === undefined
        ? {}
        : { nextDueAt: occurrence.nextDueAt }),
    });
    return run;
  }

  private async requiresBootstrap(processName: string): Promise<boolean> {
    return await this.database.sync.isBootstrapRequired(processName);
  }

  private async loadSchedule(
    database: AsyncPersistenceOperation,
    processName: string,
  ): Promise<SyncScheduleRegistration | undefined> {
    const row = await this.loadScheduleStorage(database, processName);
    return row === undefined ? undefined : this.toRegistration(row);
  }

  private async loadScheduleStorage(
    database: AsyncPersistenceOperation,
    processName: string,
  ): Promise<SyncScheduleStorageSnapshot | undefined> {
    const loaded = await this.storage(database).schedule.load({ processName });
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  private async loadScheduleOrThrow(
    database: AsyncPersistenceOperation,
    processName: string,
  ): Promise<SyncScheduleRegistration> {
    const schedule = await this.loadSchedule(database, processName);
    if (schedule === undefined) {
      throw new Error(`Sync Schedule ${processName} is not registered`);
    }
    return schedule;
  }

  private async loadRun(
    database: AsyncPersistenceOperation,
    runId: string,
  ): Promise<SyncOccurrenceStorageSnapshot | undefined> {
    const loaded = await this.storage(database).syncOccurrence.load({
      syncRunId: runId,
    });
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  private async loadRunOrThrow(
    database: AsyncPersistenceOperation,
    runId: string,
  ): Promise<SyncOccurrenceStorageSnapshot> {
    const run = await this.loadRun(database, runId);
    if (run === undefined) throw new Error(`Sync Run ${runId} does not exist`);
    return run;
  }

  private async loadRunForOccurrence(
    database: AsyncPersistenceOperation,
    processName: string,
    scheduledOccurrenceAt: string,
  ): Promise<SyncOccurrenceStorageSnapshot | undefined> {
    const loaded =
      await this.storage(database).syncOccurrence.loadForOccurrence({
        processName,
        scheduledOccurrenceAt,
      });
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  private async execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    database: AsyncPersistenceOperation,
    sql: string,
    parameters: readonly unknown[],
  ): Promise<{ rows: Row[]; affectedRows: number }> {
    return await database.execute<Row>(
      this.parameterize(sql),
      parameters,
    );
  }

  private parameterize(sql: string): string {
    if (this.database.driver !== 'postgres') return sql;
    let index = 0;
    return sql.replaceAll('?', () => `$${index += 1}`);
  }

  private toRegistration(
    row: SyncScheduleStorageSnapshot,
  ): SyncScheduleRegistration {
    return {
      processName: row.processName,
      sourceSystem: row.sourceSystem,
      eventType: row.eventType,
      bootstrapPolicy: row.bootstrapPolicy,
      revision: String(row.revision),
      recurrence: row.recurrence as SyncScheduleRegistration['recurrence'],
      timeZone: row.timeZone,
      enabled: row.enabled,
      nextDueAt: row.nextDueAt,
      ...(row.lastOccurrenceAt === null
        ? {}
        : { lastOccurrenceAt: row.lastOccurrenceAt }),
      ...(row.activeRunId === null
        ? {}
        : { activeRunId: row.activeRunId }),
    };
  }

  private toClaim(row: SyncOccurrenceStorageSnapshot): SyncRunClaim {
    if (row.leaseOwner === null || row.leaseExpiresAt === null) {
      throw new Error(`Sync Run ${row.syncRunId} has no active lease`);
    }
    return {
      id: row.syncRunId,
      processName: row.processName,
      scheduledOccurrenceAt: row.scheduledOccurrenceAt,
      triggerId: row.triggerId,
      phase: row.phase as SyncRunClaim['phase'],
      attempts: row.attempts,
      leaseOwner: row.leaseOwner,
      leaseExpiresAt: row.leaseExpiresAt,
    };
  }

  private storage(database: AsyncPersistenceOperation) {
    return getSelectedSyncStorageCapabilities(database);
  }

  private assertTimeZone(timeZone: string): void {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date());
    } catch (error) {
      throw new Error(`Invalid IANA time zone "${timeZone}"`, { cause: error });
    }
  }
}
