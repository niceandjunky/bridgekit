// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import type { DatabaseConnection } from '../persistence/database.js';
import {
  syncScheduleDefinitionSchema,
  type SyncRecurrence,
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

interface ScheduleRow {
  process_name: string;
  source_system: string;
  event_type: string;
  bootstrap_policy: SyncScheduleRegistration['bootstrapPolicy'];
  revision: number;
  recurrence: string;
  time_zone: string;
  enabled: number;
  next_due_at: string;
  last_occurrence_at: string | null;
  active_run_id: string | null;
}

interface RunRow {
  id: string;
  process_name: string;
  scheduled_occurrence_at: string;
  trigger_id: string;
  phase: SyncRunClaim['phase'];
  attempts: number;
  lease_owner: string | null;
  lease_expires_at: string | null;
}

export interface SyncScheduleClaimOptions {
  owner: string;
  now?: Date;
  leaseDurationMs?: number;
}

export class SyncScheduleService {
  public constructor(private readonly database: DatabaseConnection) {}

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
      this.database.prepare(`
        INSERT INTO sync_schedules (
          process_name,
          source_system,
          event_type,
          bootstrap_policy,
          recurrence,
          time_zone,
          enabled,
          next_due_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(process_name) DO NOTHING
      `).run(
        definition.processName,
        definition.sourceSystem,
        definition.eventType,
        definition.bootstrapPolicy,
        JSON.stringify(definition.recurrence),
        definition.timeZone,
        definition.enabled ? 1 : 0,
        nextDueAt.toISOString(),
      );
      this.database.prepare(`
        UPDATE sync_schedules
        SET bootstrap_policy = ?,
            revision = revision + CASE
              WHEN bootstrap_policy != ? THEN 1
              ELSE 0
            END,
            updated_at = CURRENT_TIMESTAMP
        WHERE process_name = ?
      `).run(
        definition.bootstrapPolicy,
        definition.bootstrapPolicy,
        definition.processName,
      );
      const bootstrapRequired = this.requiresBootstrap(definition.processName);
      this.database.prepare(`
        UPDATE sync_schedules
        SET bootstrap_was_enabled = CASE
              WHEN ? THEN COALESCE(bootstrap_was_enabled, enabled)
              ELSE NULL
            END,
            enabled = CASE
              WHEN ? THEN 0
              ELSE COALESCE(bootstrap_was_enabled, enabled)
            END,
            updated_at = CURRENT_TIMESTAMP
        WHERE process_name = ?
      `).run(
        bootstrapRequired ? 1 : 0,
        bootstrapRequired ? 1 : 0,
        definition.processName,
      );
      return this.loadSchedule(definition.processName);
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
    const clock = options.clock ?? (() => options.now ?? new Date());
    const now = clock();
    if (options.owner.trim().length === 0) {
      throw new Error('Schedule lease owner is required');
    }
    const leaseDurationMs = options.leaseDurationMs ?? 5 * 60_000;
    if (!Number.isFinite(leaseDurationMs) || leaseDurationMs <= 0) {
      throw new Error('Schedule lease duration must be positive');
    }
    this.register(definition, now);
    const schedule = this.loadScheduleOrThrow(definition.processName);
    let claim: SyncRunClaim | undefined;
    if (schedule.activeRunId !== undefined) {
      const activeRun = this.loadRunOrThrow(schedule.activeRunId);
      if (activeRun.phase === 'ACTIONS_READY') {
        return {
          status: 'DOWNSTREAM_ACTIVE',
          processName: schedule.processName,
          runId: activeRun.id,
          scheduledOccurrenceAt: activeRun.scheduled_occurrence_at,
          triggerId: activeRun.trigger_id,
        };
      }
      claim = this.database.transaction(() =>
        this.resumeActiveRun(
          activeRun.id,
          options.owner,
          now,
          new Date(now.getTime() + leaseDurationMs).toISOString(),
          schedule.processName,
        )
      )();
    } else if (this.requiresBootstrap(definition.processName)) {
      return {
        status: 'BOOTSTRAP_GATED',
        processName: definition.processName,
      };
    } else {
      claim = this.claimDue(definition.processName, {
        owner: options.owner,
        now,
        leaseDurationMs,
      });
    }

    if (claim === undefined) {
      return {
        status: 'IDLE',
        processName: definition.processName,
      };
    }
    const pollingClaim = this.advancePhaseWithLease(
      claim.id,
      options.owner,
      clock(),
    );
    if (pollingClaim === undefined) {
      return {
        status: 'LEASE_LOST',
        processName: definition.processName,
        runId: claim.id,
      };
    }
    const controller = new AbortController();
    const heartbeat = setInterval(() => {
      try {
        this.renewLease(
          pollingClaim.id,
          options.owner,
          clock(),
          leaseDurationMs,
        );
      } catch (error) {
        controller.abort(error);
      }
    }, Math.max(1, Math.floor(leaseDurationMs / 3)));
    heartbeat.unref();

    try {
      const processing = await options.processClaim(
        pollingClaim,
        controller.signal,
      );
      if (controller.signal.aborted) {
        return {
          status: 'LEASE_LOST',
          processName: definition.processName,
          runId: claim.id,
        };
      }
      if (processing === undefined) {
        throw new Error(
          `Sync Run ${claim.id} did not publish processing evidence`,
        );
      }
      const completedClaim = this.completeClaimWithLease(
        claim.id,
        options.owner,
        processing,
        clock(),
      );
      if (completedClaim === undefined) {
        return {
          status: 'LEASE_LOST',
          processName: definition.processName,
          runId: claim.id,
        };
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
      if (
        controller.signal.aborted
        || !this.ownsActiveLease(claim.id, options.owner, clock())
      ) {
        return {
          status: 'LEASE_LOST',
          processName: definition.processName,
          runId: claim.id,
        };
      }
      const safeCategory = errorCategory(error);
      this.releaseForRetry(claim.id, options.owner, error, clock());
      if (!this.ownsUnleasedRetry(claim.id)) {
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

  public claimDue(
    processName: string,
    options: SyncScheduleClaimOptions,
  ): SyncRunClaim | undefined {
    if (options.owner.trim().length === 0) {
      throw new Error('Schedule lease owner is required');
    }
    const now = options.now ?? new Date();
    const leaseDurationMs = options.leaseDurationMs ?? 5 * 60_000;
    if (!Number.isFinite(leaseDurationMs) || leaseDurationMs <= 0) {
      throw new Error('Schedule lease duration must be positive');
    }
    const leaseExpiresAt = new Date(
      now.getTime() + leaseDurationMs,
    ).toISOString();

    return this.database.transaction(() => {
      const schedule = this.loadSchedule(processName);
      if (
        schedule === undefined
        || !schedule.enabled
        || this.requiresBootstrap(processName)
      ) {
        return undefined;
      }
      if (schedule.activeRunId !== undefined) {
        return this.resumeActiveRun(
          schedule.activeRunId,
          options.owner,
          now,
          leaseExpiresAt,
          processName,
        );
      }

      if (schedule.nextDueAt > now.toISOString()) {
        return undefined;
      }
      const occurrenceAt = latestOccurrenceAtOrBefore(
        schedule.recurrence,
        schedule.timeZone,
        now,
      );
      const nextDueAt = nextOccurrence(
        schedule.recurrence,
        schedule.timeZone,
        occurrenceAt,
      ).toISOString();
      const run = this.persistOccurrence(
        schedule,
        {
          occurrenceAt: occurrenceAt.toISOString(),
          sourceKind: 'schedule',
          owner: options.owner,
          leaseExpiresAt,
          nextDueAt,
        },
      );
      return this.toClaim(run);
    })();
  }

  public getSchedule(
    processName: string,
  ): SyncScheduleRegistration | undefined {
    return this.loadSchedule(processName);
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
      this.database.prepare(`
        UPDATE sync_schedules
        SET recurrence = ?,
            time_zone = ?,
            next_due_at = ?,
            revision = revision + 1,
            updated_at = CURRENT_TIMESTAMP
        WHERE process_name = ?
      `).run(
        JSON.stringify(command.recurrence),
        command.timeZone,
        nextDueAt.toISOString(),
        command.processName,
      );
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
      this.database.prepare(`
        UPDATE sync_schedules
        SET next_due_at = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE process_name = ?
      `).run(nextDueAt, processName);
    }
    return this.loadScheduleOrThrow(processName);
  }

  public requestManualRun(
    processName: string,
    now = new Date(),
  ): ManualSyncRunRequest {
    return this.database.transaction(() => {
      const schedule = this.loadSchedule(processName);
      if (schedule === undefined) {
        return {
          accepted: false,
          status: 'REJECTED',
          processName,
          reason: 'SCHEDULE_NOT_REGISTERED',
        };
      }
      if (this.requiresBootstrap(processName)) {
        return {
          accepted: false,
          status: 'REJECTED',
          processName,
          reason: 'BOOTSTRAP_REQUIRED',
        };
      }
      if (!schedule.enabled) {
        return {
          accepted: false,
          status: 'REJECTED',
          processName,
          reason: 'SCHEDULE_DISABLED',
        };
      }
      if (schedule.activeRunId !== undefined) {
        return {
          accepted: false,
          status: 'REJECTED',
          processName,
          reason: 'ACTIVE_RUN',
          activeRunId: schedule.activeRunId,
        };
      }

      const occurrenceAt = now.toISOString();
      const existingRun = this.database.prepare(`
        SELECT id
        FROM sync_runs
        WHERE process_name = ?
          AND scheduled_occurrence_at = ?
      `).get<{ id: string }>(processName, occurrenceAt);
      if (existingRun !== undefined) {
        return {
          accepted: false,
          status: 'REJECTED',
          processName,
          reason: 'OCCURRENCE_EXISTS',
          existingRunId: existingRun.id,
        };
      }
      const run = this.persistOccurrence(schedule, {
        occurrenceAt,
        sourceKind: 'manual',
      });
      return {
        accepted: true,
        status: 'ACCEPTED',
        processName,
        runId: run.id,
        triggerId: run.trigger_id,
        scheduledOccurrenceAt: run.scheduled_occurrence_at,
      };
    })();
  }

  public runNow(
    processName: string,
    owner: string,
    now = new Date(),
    leaseDurationMs = 5 * 60_000,
  ): SyncRunClaim | undefined {
    if (owner.trim().length === 0) {
      throw new Error('Schedule lease owner is required');
    }
    if (!Number.isFinite(leaseDurationMs) || leaseDurationMs <= 0) {
      throw new Error('Schedule lease duration must be positive');
    }
    const leaseExpiresAt = new Date(
      now.getTime() + leaseDurationMs,
    ).toISOString();

    return this.database.transaction(() => {
      const schedule = this.loadScheduleOrThrow(processName);
      if (this.requiresBootstrap(processName)) {
        return undefined;
      }
      if (schedule.activeRunId !== undefined) {
        return this.resumeActiveRun(
          schedule.activeRunId,
          owner,
          now,
          leaseExpiresAt,
          processName,
        );
      }

      const occurrenceAt = now.toISOString();
      const run = this.persistOccurrence(
        schedule,
        {
          occurrenceAt,
          sourceKind: 'manual',
          owner,
          leaseExpiresAt,
        },
      );
      return this.toClaim(run);
    })();
  }

  public renewLease(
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
    const changed = this.database.prepare(`
      UPDATE sync_runs
      SET lease_expires_at = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND completed_at IS NULL
        AND lease_owner = ?
        AND lease_expires_at > ?
    `).run(
      new Date(now.getTime() + leaseDurationMs).toISOString(),
      runId,
      owner,
      now.toISOString(),
    );
    if (changed.changes !== 1) {
      throw new Error(`Cannot renew Sync Run ${runId} for owner ${owner}`);
    }
    this.database.prepare(`
      UPDATE sync_schedules
      SET lease_expires_at = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE active_run_id = ? AND lease_owner = ?
    `).run(
      new Date(now.getTime() + leaseDurationMs).toISOString(),
      runId,
      owner,
    );
    return this.toClaim(this.loadRunOrThrow(runId));
  }

  public advancePhase(
    runId: string,
    owner: string,
    phase: 'POLLING' | 'RECONCILING' | 'ACTIONS_READY',
    pollingRunId?: string,
    reconciliationRunId?: string,
  ): SyncRunClaim {
    this.database.sync.advanceSyncProcess({
      syncRunId: runId,
      leaseOwner: owner,
      phase,
      ...(pollingRunId === undefined ? {} : { pollingRunId }),
      ...(reconciliationRunId === undefined
        ? {}
        : { reconciliationRunId }),
    });
    return this.toClaim(this.loadRunOrThrow(runId));
  }

  public completeClaim(
    runId: string,
    owner: string,
    processing: SyncClaimProcessResult,
  ): SyncRunClaim {
    this.database.sync.completeSyncClaim({
      syncRunId: runId,
      leaseOwner: owner,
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

  public releaseForRetry(
    runId: string,
    owner: string,
    error: unknown,
    now?: Date,
  ): void {
    this.database.transaction(() => {
      const message = errorCategory(error);
      const expiryClause = now === undefined
        ? ''
        : 'AND lease_expires_at > ?';
      const changed = this.database.prepare(`
        UPDATE sync_runs
        SET phase = 'PENDING_POLL',
            error_message = ?,
            lease_owner = NULL,
            lease_expires_at = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
          AND completed_at IS NULL
          AND lease_owner = ?
          ${expiryClause}
      `).run(
        ...(now === undefined
          ? [message, runId, owner]
          : [message, runId, owner, now.toISOString()]),
      );
      if (changed.changes !== 1) {
        return;
      }
      this.database.prepare(`
        UPDATE sync_schedules
        SET lease_owner = NULL,
            lease_expires_at = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE active_run_id = ? AND lease_owner = ?
      `).run(runId, owner);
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
    const row = this.database.prepare(`
      SELECT process_name, source_system, event_type, recurrence, time_zone,
             bootstrap_policy, enabled, next_due_at, last_occurrence_at,
             active_run_id, revision
      FROM sync_schedules
      WHERE process_name = ?
    `).get<ScheduleRow>(processName);
    return row === undefined ? undefined : this.toRegistration(row);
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
    this.loadScheduleOrThrow(processName);
    const bootstrapRequired = this.requiresBootstrap(processName);
    const state = this.database.prepare(`
      SELECT enabled, bootstrap_was_enabled
      FROM sync_schedules
      WHERE process_name = ?
    `).get(processName) as {
      enabled: number;
      bootstrap_was_enabled: number | null;
    };
    const previousIntent = state.bootstrap_was_enabled ?? state.enabled;
    const revisionIncrement = previousIntent === (enabled ? 1 : 0) ? 0 : 1;
    this.database.prepare(`
      UPDATE sync_schedules
      SET bootstrap_was_enabled = CASE
            WHEN ? THEN ?
            ELSE NULL
          END,
          enabled = CASE
            WHEN ? THEN 0
            ELSE ?
          END,
          revision = revision + ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE process_name = ?
    `).run(
      bootstrapRequired ? 1 : 0,
      enabled ? 1 : 0,
      bootstrapRequired ? 1 : 0,
      enabled ? 1 : 0,
      revisionIncrement,
      processName,
    );
    return this.loadScheduleOrThrow(processName);
  }

  private toRegistration(row: ScheduleRow): SyncScheduleRegistration {
    return {
      processName: row.process_name,
      sourceSystem: row.source_system,
      eventType: row.event_type,
      bootstrapPolicy: row.bootstrap_policy,
      revision: String(row.revision),
      recurrence: JSON.parse(row.recurrence) as SyncRecurrence,
      timeZone: row.time_zone,
      enabled: row.enabled === 1,
      nextDueAt: row.next_due_at,
      ...(row.last_occurrence_at === null
        ? {}
        : { lastOccurrenceAt: row.last_occurrence_at }),
      ...(row.active_run_id === null ? {} : { activeRunId: row.active_run_id }),
    };
  }

  private loadRunOrThrow(runId: string): RunRow {
    const run = this.loadRun(runId);
    if (run === undefined) {
      throw new Error(`Sync Run ${runId} does not exist`);
    }
    return run;
  }

  private loadRun(runId: string): RunRow | undefined {
    return this.database.prepare(`
      SELECT id, process_name, scheduled_occurrence_at, trigger_id, phase,
             attempts, lease_owner, lease_expires_at
      FROM sync_runs
      WHERE id = ?
    `).get<RunRow>(runId);
  }

  private ownsActiveLease(
    runId: string,
    owner: string,
    now: Date,
  ): boolean {
    return this.database.prepare(`
      SELECT run.id
      FROM sync_runs AS run
      INNER JOIN sync_schedules AS schedule
        ON schedule.active_run_id = run.id
      WHERE run.id = ?
        AND run.completed_at IS NULL
        AND run.lease_owner = ?
        AND run.lease_expires_at > ?
        AND schedule.lease_owner = ?
    `).get(
      runId,
      owner,
      now.toISOString(),
      owner,
    ) !== undefined;
  }

  private advancePhaseWithLease(
    runId: string,
    owner: string,
    now: Date,
  ): SyncRunClaim | undefined {
    return this.database.transaction(() => {
      if (!this.ownsActiveLease(runId, owner, now)) {
        return undefined;
      }
      return this.advancePhase(runId, owner, 'POLLING');
    })();
  }

  private completeClaimWithLease(
    runId: string,
    owner: string,
    processing: SyncClaimProcessResult,
    now: Date,
  ): SyncRunClaim | undefined {
    return this.database.transaction(() => {
      if (!this.ownsActiveLease(runId, owner, now)) {
        return undefined;
      }
      return this.completeClaim(runId, owner, processing);
    })();
  }

  private ownsUnleasedRetry(runId: string): boolean {
    const row = this.database.prepare(`
      SELECT
        run.phase,
        run.lease_owner AS run_owner,
        schedule.lease_owner AS schedule_owner
      FROM sync_runs AS run
      INNER JOIN sync_schedules AS schedule
        ON schedule.active_run_id = run.id
      WHERE run.id = ?
    `).get(runId) as
      | {
          phase: string;
          run_owner: string | null;
          schedule_owner: string | null;
        }
      | undefined;
    return row !== undefined
      && row.phase === 'PENDING_POLL'
      && row.run_owner === null
      && row.schedule_owner === null;
  }

  private resumeActiveRun(
    runId: string,
    owner: string,
    now: Date,
    leaseExpiresAt: string,
    processName: string,
  ): SyncRunClaim | undefined {
    const activeRun = this.loadRun(runId);
    if (activeRun === undefined) {
      throw new Error(
        `Schedule ${processName} references missing run ${runId}`,
      );
    }
    if (activeRun.phase === 'ACTIONS_READY') {
      return undefined;
    }
    if (
      activeRun.lease_expires_at !== null
      && activeRun.lease_expires_at > now.toISOString()
    ) {
      return activeRun.lease_owner === owner
        ? this.toClaim(activeRun)
        : undefined;
    }
    const changed = this.database.prepare(`
      UPDATE sync_runs
      SET lease_owner = ?,
          lease_expires_at = ?,
          attempts = attempts + 1,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND completed_at IS NULL
        AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
    `).run(
      owner,
      leaseExpiresAt,
      runId,
      now.toISOString(),
    );
    if (changed.changes !== 1) {
      return undefined;
    }
    this.database.prepare(`
      UPDATE sync_schedules
      SET lease_owner = ?,
          lease_expires_at = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE process_name = ?
    `).run(owner, leaseExpiresAt, processName);
    return this.toClaim(this.loadRunOrThrow(runId));
  }

  private persistOccurrence(
    schedule: SyncScheduleRegistration,
    occurrence: {
      occurrenceAt: string;
      sourceKind: 'schedule' | 'manual';
      owner?: string;
      leaseExpiresAt?: string;
      nextDueAt?: string;
    },
  ): RunRow {
    const sourceId =
      `${occurrence.sourceKind}:${schedule.processName}:`
      + occurrence.occurrenceAt;
    const triggerId = randomUUID();
    this.database.prepare(`
      INSERT INTO triggers (
        id,
        source_system,
        event_type,
        source_id,
        raw_payload,
        status,
        idempotency_key
      ) VALUES (?, ?, ?, ?, ?, 'pending', ?)
      ON CONFLICT(source_system, source_id) DO NOTHING
    `).run(
      triggerId,
      schedule.sourceSystem,
      schedule.eventType,
      sourceId,
      JSON.stringify({
        processName: schedule.processName,
        scheduledOccurrenceAt: occurrence.occurrenceAt,
        ...(occurrence.sourceKind === 'manual' ? { manual: true } : {}),
      }),
      `${triggerId}#trigger`,
    );
    const trigger = this.database.prepare(`
      SELECT id
      FROM triggers
      WHERE source_system = ? AND source_id = ?
    `).get<{ id: string }>(schedule.sourceSystem, sourceId);
    if (trigger === undefined) {
      throw new Error(
        `Failed to persist ${occurrence.sourceKind} Trigger `
          + `for ${schedule.processName}`,
      );
    }
    const existingRun = this.database.prepare(`
      SELECT id
      FROM sync_runs
      WHERE process_name = ? AND scheduled_occurrence_at = ?
    `).get<{ id: string }>(
      schedule.processName,
      occurrence.occurrenceAt,
    );
    const runId = existingRun?.id ?? randomUUID();
    if (existingRun === undefined) {
      this.database.prepare(`
        INSERT INTO sync_runs (
          id,
          process_name,
          scheduled_occurrence_at,
          trigger_id,
          phase,
          attempts,
          lease_owner,
          lease_expires_at
        ) VALUES (?, ?, ?, ?, 'PENDING_POLL', ?, ?, ?)
      `).run(
        runId,
        schedule.processName,
        occurrence.occurrenceAt,
        trigger.id,
        occurrence.owner === undefined ? 0 : 1,
        occurrence.owner ?? null,
        occurrence.leaseExpiresAt ?? null,
      );
    } else {
      this.database.prepare(`
        UPDATE sync_runs
        SET phase = 'PENDING_POLL',
            attempts = attempts + ?,
            lease_owner = ?,
            lease_expires_at = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        occurrence.owner === undefined ? 0 : 1,
        occurrence.owner ?? null,
        occurrence.leaseExpiresAt ?? null,
        runId,
      );
    }
    this.database.prepare(`
      UPDATE sync_schedules
      SET next_due_at = COALESCE(?, next_due_at),
          last_occurrence_at = ?,
          active_run_id = ?,
          lease_owner = ?,
          lease_expires_at = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE process_name = ?
    `).run(
      occurrence.nextDueAt ?? null,
      occurrence.occurrenceAt,
      runId,
      occurrence.owner ?? null,
      occurrence.leaseExpiresAt ?? null,
      schedule.processName,
    );
    return this.loadRunOrThrow(runId);
  }

  private toClaim(row: RunRow): SyncRunClaim {
    if (row.lease_owner === null || row.lease_expires_at === null) {
      throw new Error(`Sync Run ${row.id} has no active lease`);
    }
    return {
      id: row.id,
      processName: row.process_name,
      scheduledOccurrenceAt: row.scheduled_occurrence_at,
      triggerId: row.trigger_id,
      phase: row.phase,
      attempts: row.attempts,
      leaseOwner: row.lease_owner,
      leaseExpiresAt: row.lease_expires_at,
    };
  }
}

interface ZonedDateTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

export function nextOccurrence(
  recurrence: SyncRecurrence,
  timeZone: string,
  after: Date,
): Date {
  if (Number.isNaN(after.getTime())) {
    throw new Error('Schedule comparison time must be a valid date');
  }

  const localAfter = zonedDateTime(after, timeZone);
  if (recurrence.type === 'hourly') {
    for (let hours = 0; hours < 56; hours += 1) {
      const localHour = addWallClockHours(localAfter, hours);
      const candidate = resolveWallClockOccurrence(
        localHour,
        localHour.hour,
        recurrence.minute,
        timeZone,
      );
      if (candidate.getTime() > after.getTime()) {
        return candidate;
      }
    }
    throw new Error(
      `Could not calculate the next hourly ${timeZone} schedule occurrence`,
    );
  }

  for (let offset = 0; offset < 8; offset += 1) {
    const localDate = addCalendarDays(
      localAfter.year,
      localAfter.month,
      localAfter.day,
      offset,
    );
    const candidate = resolveDailyOccurrence(
      localDate,
      recurrence.localTime,
      timeZone,
    );
    if (candidate.getTime() > after.getTime()) {
      return candidate;
    }
  }

  throw new Error(
    `Could not calculate the next ${timeZone} schedule occurrence`,
  );
}

function latestOccurrenceAtOrBefore(
  recurrence: SyncRecurrence,
  timeZone: string,
  now: Date,
): Date {
  if (recurrence.type === 'hourly') {
    const localNow = zonedDateTime(now, timeZone);
    for (let hours = 0; hours > -56; hours -= 1) {
      const localHour = addWallClockHours(localNow, hours);
      const candidate = resolveWallClockOccurrence(
        localHour,
        localHour.hour,
        recurrence.minute,
        timeZone,
      );
      if (candidate.getTime() <= now.getTime()) {
        return candidate;
      }
    }
    throw new Error(`Could not find a recent hourly occurrence in ${timeZone}`);
  }

  const localNow = zonedDateTime(now, timeZone);
  for (let offset = 0; offset > -3; offset -= 1) {
    const date = addCalendarDays(
      localNow.year,
      localNow.month,
      localNow.day,
      offset,
    );
    const candidate = resolveDailyOccurrence(
      date,
      recurrence.localTime,
      timeZone,
    );
    if (candidate.getTime() <= now.getTime()) {
      return candidate;
    }
  }
  throw new Error(`Could not find a recent daily occurrence in ${timeZone}`);
}

function resolveDailyOccurrence(
  date: Pick<ZonedDateTime, 'year' | 'month' | 'day'>,
  localTime: string,
  timeZone: string,
): Date {
  const [hour, minute] = localTime.split(':').map(Number);
  return resolveWallClockOccurrence(date, hour, minute, timeZone);
}

function resolveWallClockOccurrence(
  date: Pick<ZonedDateTime, 'year' | 'month' | 'day'>,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const targetAsUtc = Date.UTC(
    date.year,
    date.month - 1,
    date.day,
    hour,
    minute,
  );
  const offsets = sampleUtcOffsetsNearTarget(timeZone, targetAsUtc);
  const exact = offsets
    .map((offset) => new Date(targetAsUtc - offset))
    .filter((candidate) => {
      const local = zonedDateTime(candidate, timeZone);
      return local.year === date.year
        && local.month === date.month
        && local.day === date.day
        && local.hour === hour
        && local.minute === minute;
    })
    .sort((left, right) => left.getTime() - right.getTime());
  if (exact[0] !== undefined) {
    return exact[0];
  }

  const start = Math.min(...offsets.map((offset) => targetAsUtc - offset));
  for (let instant = start; instant <= start + 4 * 60 * 60_000;
    instant += 60_000
  ) {
    const candidate = new Date(instant);
    const local = zonedDateTime(candidate, timeZone);
    const targetValue = hour * 60 + minute;
    const localValue = local.hour * 60 + local.minute;
    if (
      local.year === date.year
      && local.month === date.month
      && local.day === date.day
      && localValue >= targetValue
    ) {
      return candidate;
    }
  }
  throw new Error(
    `Could not resolve ${date.year}-${date.month}-${date.day} `
      + `${String(hour).padStart(2, '0')}:${String(minute)
        .padStart(2, '0')} in ${timeZone}`,
  );
}

function sampleUtcOffsetsNearTarget(
  timeZone: string,
  instant: number,
): readonly number[] {
  const offsets = new Set<number>();
  for (const shift of [-36, -12, 0, 12, 36]) {
    const sample = instant + shift * 60 * 60_000;
    offsets.add(zonedOffset(new Date(sample), timeZone));
  }
  return [...offsets];
}

function zonedOffset(date: Date, timeZone: string): number {
  const local = zonedDateTime(date, timeZone);
  return Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
    local.second,
  ) - date.getTime();
}

function zonedDateTime(date: Date, timeZone: string): ZonedDateTime {
  let formatter = formatterCache.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timeZone, formatter);
  }
  const parts = Object.fromEntries(
    formatter.formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, Number(part.value)]),
  );
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

function addCalendarDays(
  year: number,
  month: number,
  day: number,
  days: number,
): Pick<ZonedDateTime, 'year' | 'month' | 'day'> {
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function addWallClockHours(
  date: ZonedDateTime,
  hours: number,
): Pick<ZonedDateTime, 'year' | 'month' | 'day' | 'hour'> {
  const shifted = new Date(Date.UTC(
    date.year,
    date.month - 1,
    date.day,
    date.hour + hours,
  ));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
  };
}
