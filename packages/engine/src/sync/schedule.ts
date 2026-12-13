// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import type {
  AppPersistence,
  PersistenceStatement,
} from '../persistence/app-persistence-contract.js';
import {
  syncScheduleDefinitionSchema,
  type SyncRunClaim,
  type SyncClaimProcessResult,
  type SyncScheduleAdvancementOptions,
  type SyncScheduleAdvancementOutcome,
  type SyncScheduleDefinition,
  type SyncScheduleRegistration,
} from '../contracts/sync-schedule.js';
import type {
  ManualSyncRunRequest,
  SyncScheduleInspection,
  UpdateSyncScheduleRecurrenceInput,
} from '../contracts/sync-persistence.js';
import {
  SyncPersistenceCommandError,
  updateSyncScheduleRecurrenceInputSchema,
} from '../contracts/sync-persistence.js';
import { errorCategory } from '../error-category.js';
import {
  advanceSyncSchedule,
  claimSyncSchedule,
  resumeSyncScheduleClaim,
  type SyncScheduleAdvancementAdapter,
  type SyncScheduleClaimAdapter,
} from './schedule-advancement.js';
import {
  nextOccurrence,
} from './schedule-recurrence.js';
import {
  executeSyncEngineSyncManualRunAdmissionTransition,
  executeSyncEngineSyncScheduleBootstrapTransition,
  executeSyncEngineSyncScheduleIntentTransition,
  planEngineSyncOccurrenceIdentity,
  type EngineSyncOccurrenceIdentity,
} from '../persistence/engine-sync-schedule-transition.js';
import {
  getSelectedSyncStorageCapabilities,
  type SyncOccurrenceStorageSnapshot,
  type SyncScheduleStorageSnapshot,
} from '../persistence/sync-storage-capabilities.js';

interface SyncScheduleClaimOptions {
  owner: string;
  now?: Date;
  leaseDurationMs?: number;
}

interface SynchronousScheduleDatabase extends AppPersistence {
  prepare(sql: string): PersistenceStatement;
}

export class SyncScheduleService {
  public constructor(
    private readonly database: SynchronousScheduleDatabase,
  ) {}

  public register(
    input: SyncScheduleDefinition,
    now = new Date(),
  ): SyncScheduleRegistration {
    const definition = syncScheduleDefinitionSchema.parse(input);
    this.assertTimeZone(definition.timeZone);
    const nextDueAt = nextOccurrence(
      definition.recurrence,
      definition.timeZone,
      now,
    );

    const schedule = this.database.transaction(() => {
      syncStorageResult(this.storage().schedule.register({
        processName: definition.processName,
        sourceSystem: definition.sourceSystem,
        eventType: definition.eventType,
        bootstrapPolicy: definition.bootstrapPolicy,
        recurrence: definition.recurrence,
        timeZone: definition.timeZone,
        enabled: definition.enabled,
        nextDueAt: nextDueAt.toISOString(),
      }));
      return executeSyncEngineSyncScheduleBootstrapTransition({
        policy: definition.bootstrapPolicy,
      }, {
        latestBootstrapRunId: () =>
          this.database.sync.getLatestBootstrapRun(
            definition.processName,
          )?.id,
        createAwaitingBootstrap: () => {
          const schedule = this.loadScheduleOrThrow(definition.processName);
          this.database.prepare(`
            INSERT INTO sync_bootstrap_runs (
              id, process_name, source_system_id, sync_run_id, status,
              schedule_was_enabled
            ) VALUES (?, ?, ?, ?, 'AWAITING_START', ?)
          `).run(
            randomUUID(),
            definition.processName,
            definition.sourceSystem,
            randomUUID(),
            Number(schedule.enabled),
          );
        },
        bootstrapRequired: () =>
          this.requiresBootstrap(definition.processName),
        applyBootstrapGate: (bootstrapRequired) => {
          syncStorageResult(this.storage().schedule.applyBootstrapGate({
            processName: definition.processName,
            required: bootstrapRequired,
          }));
          return this.loadSchedule(definition.processName);
        },
      });
    })();
    if (schedule === undefined) {
      throw new Error(
        `Failed to persist schedule ${definition.processName}`,
      );
    }
    return schedule;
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

  private claimDue(
    processName: string,
    options: SyncScheduleClaimOptions,
  ): SyncRunClaim | undefined {
    const now = options.now ?? new Date();
    const leaseDurationMs = options.leaseDurationMs ?? 5 * 60_000;
    return this.database.transaction(() => syncStorageResult(
      claimSyncSchedule(this.createClaimAdapter(), {
        processName,
        owner: options.owner,
        now,
        leaseDurationMs,
      }),
    ))();
  }

  public getSchedule(
    processName: string,
  ): SyncScheduleRegistration | undefined {
    return this.loadSchedule(processName);
  }

  public isBootstrapAwaitingStart(processName: string): boolean {
    return this.database.sync.getLatestBootstrapRun(processName)?.status
      === 'AWAITING_START';
  }

  public inspect(
    processName: string,
    now = new Date(),
  ): SyncScheduleInspection {
    const schedule = this.loadScheduleOrThrow(processName);
    return {
      processName: schedule.processName,
      revision: schedule.revision,
      enabled: schedule.enabled,
      recurrence: schedule.recurrence,
      timeZone: schedule.timeZone,
      nextDueAt: schedule.nextDueAt,
      due: schedule.nextDueAt <= now.toISOString(),
      ...(schedule.lastOccurrenceAt === undefined
        ? {}
        : { lastOccurrenceAt: schedule.lastOccurrenceAt }),
      ...(schedule.activeRunId === undefined
        ? {}
        : { activeRunId: schedule.activeRunId }),
      bootstrapGate: {
        policy: schedule.bootstrapPolicy,
        required: this.requiresBootstrap(processName),
      },
    };
  }

  public updateRecurrence(
    input: UpdateSyncScheduleRecurrenceInput,
  ): SyncScheduleInspection {
    const command = updateSyncScheduleRecurrenceInputSchema.parse(input);
    this.assertTimeZone(command.timeZone);
    const now = command.now ?? new Date();

    this.database.transaction(() => {
      const schedule = this.loadScheduleOrThrow(command.processName);
      if (schedule.revision !== command.expectedRevision) {
        throw new SyncPersistenceCommandError(
          'STALE_REVISION',
          `Sync Schedule ${command.processName} has a stale revision`,
        );
      }
      const recurrenceChanged =
        JSON.stringify(schedule.recurrence) !==
        JSON.stringify(command.recurrence);
      const timeZoneChanged = schedule.timeZone !== command.timeZone;
      if (!recurrenceChanged && !timeZoneChanged) {
        return;
      }
      const nextDueAt = nextOccurrence(
        command.recurrence,
        command.timeZone,
        now,
      );
      const updated = syncStorageResult(
        this.storage().schedule.updateRecurrence({
        processName: command.processName,
        recurrence: command.recurrence,
        timeZone: command.timeZone,
        nextDueAt: nextDueAt.toISOString(),
        expectedRevision: Number(command.expectedRevision),
        }),
      );
      if (updated.kind === 'CONFLICT') {
        throw new SyncPersistenceCommandError(
          'STALE_REVISION',
          `Sync Schedule ${command.processName} has a stale revision`,
        );
      }
    })();

    return this.inspect(command.processName, now);
  }

  public disable(processName: string): SyncScheduleRegistration {
    return this.setEnabled(processName, false);
  }

  public enable(
    processName: string,
    now = new Date(),
  ): SyncScheduleRegistration {
    const enabled = this.setEnabled(processName, true);
    if (enabled.activeRunId === undefined) {
      const nextDueAt = nextOccurrence(
        enabled.recurrence,
        enabled.timeZone,
        now,
      ).toISOString();
      syncStorageResult(this.storage().schedule.applyIntent({
        processName,
        bootstrapWasEnabled:
          this.loadScheduleStorage(processName)?.bootstrapWasEnabled ?? null,
        enabled: enabled.enabled,
        revisionIncrement: 0,
        nextDueAt,
      }));
    }
    return this.loadScheduleOrThrow(processName);
  }

  public requestManualRun(
    processName: string,
    now = new Date(),
  ): ManualSyncRunRequest {
    return this.database.transaction(() => {
      const schedule = this.loadSchedule(processName);
      const occurrenceAt = now.toISOString();
      const existingRun = schedule === undefined
        ? undefined
        : this.loadRunForOccurrence(processName, occurrenceAt);
      return executeSyncEngineSyncManualRunAdmissionTransition({
        processName,
        requestedAt: now,
        schedule: schedule === undefined ? undefined : {
          enabled: schedule.enabled,
          ...(schedule.activeRunId === undefined
            ? {}
            : { activeRunId: schedule.activeRunId }),
          sourceSystem: schedule.sourceSystem,
          eventType: schedule.eventType,
        },
        bootstrapRequired: schedule !== undefined &&
          this.requiresBootstrap(processName),
        existingRunId: existingRun?.syncRunId,
      }, {
        create: (occurrence) => {
          if (schedule === undefined) {
            throw new Error(
              'Manual Sync Schedule state was unexpectedly missing',
            );
          }
          const run = this.persistOccurrence(schedule, {
            occurrenceAt: occurrence.scheduledOccurrenceAt,
            sourceKind: 'manual',
            identity: occurrence.identity,
          });
          return {
            runId: run.syncRunId,
            triggerId: run.triggerId,
          };
        },
      });
    })();
  }

  private createAdvancementAdapter():
    SyncScheduleAdvancementAdapter {
    return {
      register: (definition, now) => this.register(definition, now),
      loadSchedule: (processName) =>
        this.loadScheduleOrThrow(processName),
      isBootstrapRequired: (processName) =>
        this.requiresBootstrap(processName),
      loadActiveRun: (runId, processName) => {
        const run = this.loadRun(runId);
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
      ) => this.database.transaction(() =>
        this.resumeActiveRun(
          runId,
          owner,
          now,
          leaseExpiresAt,
          processName,
        )
      )(),
      claimDue: (processName, owner, now, leaseDurationMs) =>
        this.claimDue(processName, {
          owner,
          now,
          leaseDurationMs,
        }),
      advanceToPolling: (runId, owner, now) =>
        this.advancePhase(runId, owner, 'POLLING', undefined, undefined, now),
      renewLease: (runId, owner, now, leaseDurationMs) => {
        this.renewLease(runId, owner, now, leaseDurationMs);
      },
      completeClaim: (runId, owner, processing, now) => {
        this.completeClaim(runId, owner, processing, now);
      },
      releaseForRetry: (
        runId,
        owner,
        error,
        now,
      ) => this.releaseForRetry(runId, owner, error, now),
    };
  }

  private renewLease(
    runId: string,
    owner: string,
    now = new Date(),
    leaseDurationMs = 5 * 60_000,
  ): SyncRunClaim {
    if (owner.trim().length === 0) {
      throw new Error('Schedule lease owner is required');
    }
    if (!Number.isFinite(leaseDurationMs) || leaseDurationMs <= 0) {
      throw new Error('Schedule lease duration must be positive');
    }
    const leaseExpiresAt =
      new Date(now.getTime() + leaseDurationMs).toISOString();
    const schedule = this.loadRunOrThrow(runId);
    const renewed = syncStorageResult(
      this.storage().syncOccurrence.renewLease({
      syncRunId: runId,
      leaseOwner: owner,
      leaseExpiresAt,
      now: now.toISOString(),
      }),
    );
    if (renewed.kind === 'CONFLICT') {
      throw new Error(`Cannot renew Sync Run ${runId} for owner ${owner}`);
    }
    syncStorageResult(this.storage().schedule.renewLease({
      processName: schedule.processName,
      syncRunId: runId,
      leaseOwner: owner,
      leaseExpiresAt,
    }));
    return this.toClaim(this.loadRunOrThrow(runId));
  }

  private advancePhase(
    runId: string,
    owner: string,
    phase: 'POLLING' | 'RECONCILING' | 'ACTIONS_READY',
    pollingRunId?: string,
    reconciliationRunId?: string,
    now?: Date,
  ): SyncRunClaim {
    this.database.sync.advanceSyncProcess({
      syncRunId: runId,
      leaseOwner: owner,
      ...(now === undefined ? {} : { leaseFenceAt: now.toISOString() }),
      phase,
      ...(pollingRunId === undefined ? {} : { pollingRunId }),
      ...(reconciliationRunId === undefined
        ? {}
        : { reconciliationRunId }),
    });
    return this.toClaim(this.loadRunOrThrow(runId));
  }

  private completeClaim(
    runId: string,
    owner: string,
    processing: SyncClaimProcessResult,
    now?: Date,
  ): SyncRunClaim {
    this.database.sync.completeSyncClaim({
      syncRunId: runId,
      leaseOwner: owner,
      ...(now === undefined ? {} : { leaseFenceAt: now.toISOString() }),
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
    return this.toClaim(this.loadRunOrThrow(runId));
  }

  private releaseForRetry(
    runId: string,
    owner: string,
    error: unknown,
    now?: Date,
  ): boolean {
    return this.database.transaction(() => {
      const message = errorCategory(error);
      const released = syncStorageResult(
        this.storage().syncOccurrence.release({
        syncRunId: runId,
        leaseOwner: owner,
        ...(now === undefined ? {} : { now: now.toISOString() }),
        errorMessage: message,
        }),
      );
      if (released.kind === 'CONFLICT') {
        return false;
      }
      const run = this.loadRunOrThrow(runId);
      syncStorageResult(this.storage().schedule.releaseLease({
        processName: run.processName,
        syncRunId: runId,
        leaseOwner: owner,
      }));
      return true;
    })();
  }

  private assertTimeZone(timeZone: string): void {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date());
    } catch (error) {
      throw new Error(`Invalid IANA time zone "${timeZone}"`, { cause: error });
    }

  }

  private requiresBootstrap(processName: string): boolean {
    return this.database.sync.isBootstrapRequired(processName);
  }

  private loadSchedule(processName: string): SyncScheduleRegistration | undefined {
    const row = this.loadScheduleStorage(processName);
    return row === undefined ? undefined : this.toRegistration(row);
  }

  private loadScheduleStorage(
    processName: string,
  ): SyncScheduleStorageSnapshot | undefined {
    const loaded = this.storage().schedule.load({ processName });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous schedule storage returned a Promise');
    }
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  private loadScheduleOrThrow(processName: string): SyncScheduleRegistration {
    const schedule = this.loadSchedule(processName);
    if (schedule === undefined) {
      throw new Error(`Sync Schedule ${processName} is not registered`);
    }
    return schedule;
  }

  private setEnabled(
    processName: string,
    enabled: boolean,
  ): SyncScheduleRegistration {
    const schedule = this.loadScheduleStorage(processName);
    if (schedule === undefined) {
      throw new Error(`Sync Schedule ${processName} is not registered`);
    }
    const bootstrapRequired = this.requiresBootstrap(processName);
    return executeSyncEngineSyncScheduleIntentTransition({
      bootstrapRequired,
      currentEnabled: schedule.enabled,
      storedBootstrapIntent: schedule.bootstrapWasEnabled,
      requestedEnabled: enabled,
    }, {
      apply: (intent) => {
        syncStorageResult(this.storage().schedule.applyIntent({
          processName,
          bootstrapWasEnabled: intent.bootstrapWasEnabled,
          enabled: intent.enabled,
          revisionIncrement: intent.revisionIncrement,
        }));
        return this.loadScheduleOrThrow(processName);
      },
    });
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
      ...(row.activeRunId === null ? {} : { activeRunId: row.activeRunId }),
    };
  }

  private loadRunOrThrow(runId: string): SyncOccurrenceStorageSnapshot {
    const run = this.loadRun(runId);
    if (run === undefined) {
      throw new Error(`Sync Run ${runId} does not exist`);
    }
    return run;
  }

  private loadRun(runId: string):
    SyncOccurrenceStorageSnapshot | undefined {
    const loaded = this.storage().syncOccurrence.load({ syncRunId: runId });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  private loadRunForOccurrence(
    processName: string,
    scheduledOccurrenceAt: string,
  ): SyncOccurrenceStorageSnapshot | undefined {
    const loaded = this.storage().syncOccurrence.loadForOccurrence({
      processName,
      scheduledOccurrenceAt,
    });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    return loaded.kind === 'FOUND' ? loaded.value : undefined;
  }

  private resumeActiveRun(
    runId: string,
    owner: string,
    now: Date,
    leaseExpiresAt: string,
    processName: string,
  ): SyncRunClaim | undefined {
    const resumed = resumeSyncScheduleClaim(
      this.createClaimAdapter(),
      runId,
      owner,
      now,
      leaseExpiresAt,
      processName,
    );
    if (resumed instanceof Promise) {
      throw new Error('Synchronous schedule advancement returned a Promise');
    }
    return resumed;
  }

  private createClaimAdapter(): SyncScheduleClaimAdapter {
    return {
      loadSchedule: (processName) => this.loadSchedule(processName),
      isBootstrapRequired: (processName) =>
        this.requiresBootstrap(processName),
      loadRun: (runId, processName) => {
        const run = this.loadRun(runId);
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
      loadClaim: (runId) => this.toClaim(this.loadRunOrThrow(runId)),
      claimExpiredRun: (
        runId,
        owner,
        now,
        leaseExpiresAt,
        processName,
      ) => {
        const claimed = syncStorageResult(
          this.storage().syncOccurrence.claim({
          syncRunId: runId,
          leaseOwner: owner,
          leaseExpiresAt,
          now: now.toISOString(),
          }),
        );
        if (claimed.kind === 'CONFLICT') {
          return false;
        }
        syncStorageResult(this.storage().schedule.claimLease({
          processName,
          syncRunId: runId,
          leaseOwner: owner,
          leaseExpiresAt,
        }));
        return true;
      },
      loadRunForOccurrence: (processName, scheduledOccurrenceAt) => {
        const run = this.loadRunForOccurrence(
          processName,
          scheduledOccurrenceAt,
        );
        return run === undefined
          ? undefined
          : { id: run.syncRunId, completedAt: run.completedAt };
      },
      createClaimedOccurrence: (schedule, occurrence) =>
        this.toClaim(this.persistOccurrence(schedule, {
          occurrenceAt: occurrence.occurrenceAt,
          sourceKind: 'schedule',
          owner: occurrence.owner,
          leaseExpiresAt: occurrence.leaseExpiresAt,
          nextDueAt: occurrence.nextDueAt,
        })),
      preserveOccurrence: (processName, nextDueAt) => {
        syncStorageResult(this.storage().schedule.preserveOccurrence({
          processName,
          nextDueAt,
        }));
      },
      attachOccurrence: (processName, runId) => {
        const run = this.loadRunOrThrow(runId);
        syncStorageResult(this.storage().schedule.attachOccurrence({
          processName,
          scheduledOccurrenceAt: run.scheduledOccurrenceAt,
          syncRunId: runId,
          leaseOwner: run.leaseOwner,
          leaseExpiresAt: run.leaseExpiresAt,
        }));
      },
    };
  }

  private persistOccurrence(
    schedule: SyncScheduleRegistration,
    occurrence: {
      occurrenceAt: string;
      sourceKind: 'schedule' | 'manual';
      identity?: EngineSyncOccurrenceIdentity;
      owner?: string;
      leaseExpiresAt?: string;
      nextDueAt?: string;
    },
  ): SyncOccurrenceStorageSnapshot {
    const identity = occurrence.identity ?? planEngineSyncOccurrenceIdentity({
      processName: schedule.processName,
      scheduledOccurrenceAt: occurrence.occurrenceAt,
      sourceKind: occurrence.sourceKind,
    });
    const existingRun = this.loadRunForOccurrence(
      schedule.processName,
      occurrence.occurrenceAt,
    );
    if (existingRun !== undefined) {
      return existingRun;
    }
    const runId = randomUUID();
    const run = syncStorageResult(this.storage().syncOccurrence.create({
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
    }));
    syncStorageResult(this.storage().schedule.attachOccurrence({
      processName: schedule.processName,
      scheduledOccurrenceAt: occurrence.occurrenceAt,
      syncRunId: runId,
      leaseOwner: occurrence.owner ?? null,
      leaseExpiresAt: occurrence.leaseExpiresAt ?? null,
      ...(occurrence.nextDueAt === undefined
        ? {}
        : { nextDueAt: occurrence.nextDueAt }),
    }));
    return run;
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

  private storage() {
    return getSelectedSyncStorageCapabilities(this.database);
  }
}

function syncStorageResult<Result>(
  value: Result | Promise<Result>,
): Result {
  if (value instanceof Promise) {
    throw new Error('Synchronous schedule storage returned a Promise');
  }
  return value;
}

export {
  nextOccurrence,
  latestOccurrenceAtOrBefore,
} from './schedule-recurrence.js';
