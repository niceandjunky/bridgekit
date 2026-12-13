// SPDX-License-Identifier: Apache-2.0
import {
  type SyncClaimProcessResult,
  type SyncRunClaim,
  type SyncScheduleAdvancementOptions,
  type SyncScheduleAdvancementOutcome,
  type SyncScheduleDefinition,
  type SyncScheduleRegistration,
} from '../contracts/sync-schedule.js';
import {
  SyncPersistenceCommandError,
} from '../contracts/sync-persistence.js';
import { errorCategory } from '../error-category.js';

export interface SyncScheduleAdvancementRun {
  id: string;
  phase: SyncRunClaim['phase'];
  scheduledOccurrenceAt: string;
  triggerId: string;
}

export interface SyncScheduleAdvancementAdapter {
  register(
    definition: SyncScheduleDefinition,
    now: Date,
  ): unknown;
  loadSchedule(
    processName: string,
  ): SyncScheduleRegistration;
  isBootstrapRequired(processName: string): boolean;
  loadActiveRun(
    runId: string,
    processName: string,
  ): SyncScheduleAdvancementRun;
  resumeActiveRun(
    runId: string,
    owner: string,
    now: Date,
    leaseExpiresAt: string,
    processName: string,
  ): SyncRunClaim | undefined;
  claimDue(
    processName: string,
    owner: string,
    now: Date,
    leaseDurationMs: number,
  ): SyncRunClaim | undefined;
  advanceToPolling(
    runId: string,
    owner: string,
    now: Date,
  ): SyncRunClaim;
  renewLease(
    runId: string,
    owner: string,
    now: Date,
    leaseDurationMs: number,
  ): void;
  completeClaim(
    runId: string,
    owner: string,
    processing: SyncClaimProcessResult,
    now: Date,
  ): void;
  releaseForRetry(
    runId: string,
    owner: string,
    error: unknown,
    now: Date,
  ): boolean;
}

export function advanceSyncSchedule(
  adapter: SyncScheduleAdvancementAdapter,
  definition: SyncScheduleDefinition,
  options: SyncScheduleAdvancementOptions,
): SyncScheduleAdvancementOutcome | Promise<SyncScheduleAdvancementOutcome> {
  const clock = options.clock ?? (() => options.now ?? new Date());
  const now = clock();
  if (options.owner.trim().length === 0) {
    throw new Error('Schedule lease owner is required');
  }
  const leaseDurationMs = options.leaseDurationMs ?? 5 * 60_000;
  if (!Number.isFinite(leaseDurationMs) || leaseDurationMs <= 0) {
    throw new Error('Schedule lease duration must be positive');
  }

  adapter.register(definition, now);
  const schedule = adapter.loadSchedule(definition.processName);
  let claim: SyncRunClaim | undefined;
  if (adapter.isBootstrapRequired(definition.processName)) {
    return {
      status: 'BOOTSTRAP_GATED',
      processName: definition.processName,
    };
  }
  if (schedule.activeRunId !== undefined) {
    const activeRun = adapter.loadActiveRun(
      schedule.activeRunId,
      schedule.processName,
    );
    if (activeRun.phase === 'ACTIONS_READY') {
      return {
        status: 'DOWNSTREAM_ACTIVE',
        processName: schedule.processName,
        runId: activeRun.id,
        scheduledOccurrenceAt: activeRun.scheduledOccurrenceAt,
        triggerId: activeRun.triggerId,
      };
    }
    claim = adapter.resumeActiveRun(
      activeRun.id,
      options.owner,
      now,
      new Date(now.getTime() + leaseDurationMs).toISOString(),
      schedule.processName,
    );
  } else {
    claim = adapter.claimDue(
      definition.processName,
      options.owner,
      now,
      leaseDurationMs,
    );
  }
  if (claim === undefined) {
    return {
      status: 'IDLE',
      processName: definition.processName,
    };
  }

  let pollingClaim: SyncRunClaim;
  try {
    pollingClaim = adapter.advanceToPolling(
      claim.id,
      options.owner,
      clock(),
    );
  } catch (error) {
    if (isLeaseLost(error)) {
      return {
        status: 'LEASE_LOST',
        processName: definition.processName,
        runId: claim.id,
      };
    }
    throw error;
  }
  return processClaim(
    adapter,
    definition,
    options,
    clock,
    leaseDurationMs,
    claim,
    pollingClaim,
  );
}

async function processClaim(
  adapter: SyncScheduleAdvancementAdapter,
  definition: SyncScheduleDefinition,
  options: SyncScheduleAdvancementOptions,
  clock: () => Date,
  leaseDurationMs: number,
  claim: SyncRunClaim,
  pollingClaim: SyncRunClaim,
): Promise<SyncScheduleAdvancementOutcome> {
  const controller = new AbortController();
  const heartbeat = setInterval(() => {
    try {
      const renewed = adapter.renewLease(
        pollingClaim.id,
        options.owner,
        clock(),
        leaseDurationMs,
      );
      void Promise.resolve(renewed).catch((error: unknown) => {
        controller.abort(error);
      });
    } catch (error) {
      controller.abort(error);
    }
  }, Math.max(1, Math.floor(leaseDurationMs / 3)));
  heartbeat.unref();

  let callbackFailed = false;
  try {
    let processing: SyncClaimProcessResult | undefined;
    try {
      processing = await options.processClaim(
        pollingClaim,
        controller.signal,
      );
    } catch (error) {
      callbackFailed = true;
      throw error;
    }
    if (controller.signal.aborted) {
      return {
        status: 'LEASE_LOST',
        processName: definition.processName,
        runId: claim.id,
      };
    }
    if (processing === undefined) {
      callbackFailed = true;
      throw new Error(
        `Sync Run ${claim.id} did not publish processing evidence`,
      );
    }
    try {
      await adapter.completeClaim(
        claim.id,
        options.owner,
        processing,
        clock(),
      );
    } catch (error) {
      if (isLeaseLost(error)) {
        return {
          status: 'LEASE_LOST',
          processName: definition.processName,
          runId: claim.id,
        };
      }
      throw error;
    }
    return {
      status: 'ACTIONS_READY',
      processName: definition.processName,
      runId: claim.id,
      scheduledOccurrenceAt: claim.scheduledOccurrenceAt,
      triggerId: claim.triggerId,
      attempts: claim.attempts,
    };
  } catch (error) {
    if (controller.signal.aborted) {
      return {
        status: 'LEASE_LOST',
        processName: definition.processName,
        runId: claim.id,
      };
    }
    if (
      !callbackFailed
      && !(error instanceof SyncPersistenceCommandError)
    ) {
      throw error;
    }
    const safeCategory = errorCategory(error);
    const released = await adapter.releaseForRetry(
      claim.id,
      options.owner,
      error,
      clock(),
    );
    if (!released) {
      return {
        status: 'LEASE_LOST',
        processName: definition.processName,
        runId: claim.id,
      };
    }
    return {
      status: 'RETRY_RELEASED',
      processName: definition.processName,
      runId: claim.id,
      scheduledOccurrenceAt: claim.scheduledOccurrenceAt,
      triggerId: claim.triggerId,
      attempts: claim.attempts,
      errorCategory: safeCategory,
    };
  } finally {
    clearInterval(heartbeat);
  }
}

function isLeaseLost(error: unknown): boolean {
  return error instanceof SyncPersistenceCommandError
    && error.code === 'LEASE_LOST';
}
