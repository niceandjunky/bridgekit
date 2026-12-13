// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type {
  ManualSyncRunRequest,
  SyncPersistenceModule,
  SyncScheduleInspection,
  UpdateSyncScheduleRecurrenceInput,
} from '../contracts/sync-persistence.js';
import {
  SyncPersistenceCommandError,
} from '../contracts/sync-persistence.js';
import type {
  SyncClaimProcessResult,
  SyncRunClaim,
  SyncScheduleAdvancementOptions,
  SyncScheduleAdvancementOutcome,
  SyncScheduleDefinition,
  SyncScheduleRegistration,
} from '../contracts/sync-schedule.js';
import {
  advanceSyncSchedule,
  type SyncScheduleAdvancementAdapter,
} from './schedule-advancement.js';
import { errorCategory } from '../error-category.js';

interface SynchronousSyncPersistenceConnection {
  readonly sync: SyncPersistenceModule;
}

export class SyncScheduleService {
  public constructor(
    private readonly database: SynchronousSyncPersistenceConnection,
  ) {}

  public register(
    input: SyncScheduleDefinition,
    now = new Date(),
  ): SyncScheduleRegistration {
    return this.database.sync.registerSyncSchedule({
      ...input,
      now,
    });
  }

  public async advance(
    definition: SyncScheduleDefinition,
    options: SyncScheduleAdvancementOptions,
    register?: (
      input: SyncScheduleDefinition,
      now: Date,
    ) => SyncScheduleRegistration,
  ): Promise<SyncScheduleAdvancementOutcome> {
    return await advanceSyncSchedule(
      this.createAdvancementAdapter(register),
      definition,
      options,
    );
  }

  public getSchedule(
    processName: string,
  ): SyncScheduleRegistration | undefined {
    return this.database.sync.loadSyncSchedule(processName);
  }

  public isBootstrapAwaitingStart(processName: string): boolean {
    return this.database.sync.getLatestBootstrapRun(processName)?.status ===
      'AWAITING_START';
  }

  public inspect(
    processName: string,
    now = new Date(),
  ): SyncScheduleInspection {
    return this.database.sync.inspectSyncSchedule({ processName, now });
  }

  public updateRecurrence(
    input: UpdateSyncScheduleRecurrenceInput,
  ): SyncScheduleInspection {
    return this.database.sync.updateSyncScheduleRecurrence(input);
  }

  public disable(processName: string): SyncScheduleRegistration {
    return this.database.sync.disableSyncSchedule({ processName });
  }

  public enable(
    processName: string,
    now = new Date(),
  ): SyncScheduleRegistration {
    return this.database.sync.enableSyncSchedule({ processName, now });
  }

  public requestManualRun(
    processName: string,
    now = new Date(),
  ): ManualSyncRunRequest {
    return this.database.sync.requestManualSyncRun({
      processName,
      requestedAt: now,
    });
  }

  private createAdvancementAdapter(
    register?: (
      input: SyncScheduleDefinition,
      now: Date,
    ) => SyncScheduleRegistration,
  ): SyncScheduleAdvancementAdapter {
    return {
      register: register ?? (
        (input, now) => this.register(input, now)
      ),
      loadSchedule: (processName) => this.loadScheduleOrThrow(processName),
      isBootstrapRequired: (processName) =>
        this.database.sync.isBootstrapRequired(processName),
      loadActiveRun: (runId, processName) => {
        const run = this.database.sync.inspectSyncRun(runId);
        if (run === undefined) {
          throw new Error(
            `Schedule ${processName} references missing run ${runId}`,
          );
        }
        return {
          id: run.id,
          phase: run.phase,
          scheduledOccurrenceAt: run.scheduledOccurrenceAt,
          triggerId: run.triggerId,
        };
      },
      resumeActiveRun: (
        _runId,
        owner,
        now,
        leaseExpiresAt,
        processName,
      ) => this.claimSchedule(
        processName,
        owner,
        now,
        Date.parse(leaseExpiresAt) - now.getTime(),
      ),
      claimDue: (processName, owner, now, leaseDurationMs) =>
        this.claimSchedule(processName, owner, now, leaseDurationMs),
      advanceToPolling: (runId, owner, now) => {
        this.database.sync.advanceSyncProcess({
          syncRunId: runId,
          leaseOwner: owner,
          leaseFenceAt: now.toISOString(),
          phase: 'POLLING',
        });
        return this.loadClaimOrThrow(runId);
      },
      renewLease: (runId, owner, now, leaseDurationMs) => {
        this.database.sync.renewSyncRunLease({
          syncRunId: runId,
          leaseOwner: owner,
          leaseExpiresAt:
            new Date(now.getTime() + leaseDurationMs).toISOString(),
          now,
        });
      },
      completeClaim: (runId, owner, processing, now) =>
        this.completeClaim(runId, owner, processing, now),
      releaseForRetry: (runId, owner, error, now) =>
        this.releaseForRetry(runId, owner, error, now),
    };
  }

  private claimSchedule(
    processName: string,
    owner: string,
    now: Date,
    leaseDurationMs: number,
  ): SyncRunClaim | undefined {
    return this.database.sync.claimSyncSchedule({
      processName,
      leaseOwner: owner,
      now,
      leaseDurationMs,
    });
  }

  private completeClaim(
    runId: string,
    owner: string,
    processing: SyncClaimProcessResult,
    now: Date,
  ): void {
    this.database.sync.completeSyncClaim({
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

  private releaseForRetry(
    runId: string,
    owner: string,
    error: unknown,
    now: Date,
  ): boolean {
    try {
      this.database.sync.retrySyncRun({
        syncRunId: runId,
        leaseOwner: owner,
        errorMessage: errorCategory(error),
        now,
      });
      return true;
    } catch (retryError) {
      if (
        retryError instanceof SyncPersistenceCommandError &&
        retryError.code === 'LEASE_LOST'
      ) {
        return false;
      }
      throw retryError;
    }
  }

  private loadScheduleOrThrow(
    processName: string,
  ): SyncScheduleRegistration {
    const schedule = this.database.sync.loadSyncSchedule(processName);
    if (schedule === undefined) {
      throw new Error(`Sync Schedule ${processName} is not registered`);
    }
    return schedule;
  }

  private loadClaimOrThrow(runId: string): SyncRunClaim {
    const run = this.database.sync.inspectSyncRun(runId);
    if (
      run === undefined ||
      run.leaseOwner === null ||
      run.leaseExpiresAt === null
    ) {
      throw new Error(`Sync Run ${runId} has no active lease`);
    }
    return {
      id: run.id,
      processName: run.processName,
      scheduledOccurrenceAt: run.scheduledOccurrenceAt,
      triggerId: run.triggerId,
      phase: run.phase,
      attempts: run.attempts,
      leaseOwner: run.leaseOwner,
      leaseExpiresAt: run.leaseExpiresAt,
    };
  }
}

export {
  nextOccurrence,
  latestOccurrenceAtOrBefore,
} from './schedule-recurrence.js';
