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
import type {
  AsyncPersistenceModule,
} from '../persistence/app-persistence-contract.js';
import { errorCategory } from '../error-category.js';
import {
  advanceSyncSchedule,
  type SyncScheduleAdvancementAdapter,
} from './schedule-advancement.js';

interface AsyncSyncPersistenceConnection {
  readonly sync: AsyncPersistenceModule<SyncPersistenceModule>;
}

interface ScheduleClaimOptions {
  owner: string;
  now?: Date;
  leaseDurationMs?: number;
}

export class AsyncSyncScheduleService {
  public constructor(private readonly database: AsyncSyncPersistenceConnection) {}

  public async getSchedule(
    processName: string,
  ): Promise<SyncScheduleRegistration | undefined> {
    return await this.database.sync.loadSyncSchedule(processName);
  }

  public async claimSchedule(
    processName: string,
    options: ScheduleClaimOptions,
  ): Promise<SyncRunClaim | undefined> {
    return await this.database.sync.claimSyncSchedule({
      processName,
      leaseOwner: options.owner,
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.leaseDurationMs === undefined
        ? {}
        : { leaseDurationMs: options.leaseDurationMs }),
    });
  }

  public async register(
    input: SyncScheduleDefinition,
    now = new Date(),
  ): Promise<SyncScheduleRegistration> {
    return await this.database.sync.registerSyncSchedule({
      ...input,
      now,
    });
  }

  public async isBootstrapAwaitingStart(
    processName: string,
  ): Promise<boolean> {
    const run = await this.database.sync.getLatestBootstrapRun(processName);
    return run?.status === 'AWAITING_START';
  }

  public async inspect(
    processName: string,
    now = new Date(),
  ): Promise<SyncScheduleInspection> {
    return await this.database.sync.inspectSyncSchedule({ processName, now });
  }

  public async updateRecurrence(
    input: UpdateSyncScheduleRecurrenceInput,
  ): Promise<SyncScheduleInspection> {
    return await this.database.sync.updateSyncScheduleRecurrence(input);
  }

  public async disable(
    processName: string,
  ): Promise<SyncScheduleRegistration> {
    return await this.database.sync.disableSyncSchedule({ processName });
  }

  public async enable(
    processName: string,
    now = new Date(),
  ): Promise<SyncScheduleRegistration> {
    return await this.database.sync.enableSyncSchedule({ processName, now });
  }

  public async requestManualRun(
    processName: string,
    now = new Date(),
  ): Promise<ManualSyncRunRequest> {
    return await this.database.sync.requestManualSyncRun({
      processName,
      requestedAt: now,
    });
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
        this.loadScheduleOrThrow(processName),
      isBootstrapRequired: (processName) =>
        this.database.sync.isBootstrapRequired(processName),
      loadActiveRun: async (runId, processName) => {
        const run = await this.database.sync.inspectSyncRun(runId);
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
      ) => this.claimSchedule(processName, {
        owner,
        now,
        leaseDurationMs: Date.parse(leaseExpiresAt) - now.getTime(),
      }),
      claimDue: (processName, owner, now, leaseDurationMs) =>
        this.claimSchedule(processName, {
          owner,
          now,
          leaseDurationMs,
        }),
      advanceToPolling: async (runId, owner, now) => {
        await this.database.sync.advanceSyncProcess({
          syncRunId: runId,
          leaseOwner: owner,
          leaseFenceAt: now.toISOString(),
          phase: 'POLLING',
        });
        return await this.loadClaimOrThrow(runId);
      },
      renewLease: async (runId, owner, now, leaseDurationMs) => {
        await this.database.sync.renewSyncRunLease({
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
    try {
      await this.database.sync.retrySyncRun({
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

  private async loadScheduleOrThrow(
    processName: string,
  ): Promise<SyncScheduleRegistration> {
    const schedule = await this.database.sync.loadSyncSchedule(processName);
    if (schedule === undefined) {
      throw new Error(`Sync Schedule ${processName} is not registered`);
    }
    return schedule;
  }

  private async loadClaimOrThrow(runId: string): Promise<SyncRunClaim> {
    const run = await this.database.sync.inspectSyncRun(runId);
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
