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
  SyncPersistenceCommandError,
} from '../contracts/sync-persistence.js';
import {
  syncScheduleDefinitionSchema,
  type SyncClaimProcessResult,
  type SyncRecurrence,
  type SyncRunClaim,
  type SyncScheduleAdvancementOptions,
  type SyncScheduleAdvancementOutcome,
  type SyncScheduleDefinition,
  type SyncScheduleRegistration,
} from '../contracts/sync-schedule.js';
import { errorCategory } from '../error-category.js';
import {
  ensureAsyncOccurrenceTrigger,
} from './occurrence-trigger.js';
import { nextOccurrence, latestOccurrenceAtOrBefore } from './schedule.js';
import { normalizeRemoteTimestamp } from '../persistence/remote-values.js';
import {
  evaluateEngineSyncScheduleAdmission,
  executeAsyncEngineSyncOccurrenceRecovery,
  planEngineSyncOccurrenceIdentity,
  planEngineSyncOccurrenceRecovery,
  shouldEngineAwaitSyncBootstrapStart,
} from '../persistence/engine-sync-lifecycle.js';

interface ScheduleRow {
  process_name: string;
  source_system: string;
  event_type: string;
  bootstrap_policy: SyncScheduleRegistration['bootstrapPolicy'];
  revision: number;
  recurrence: string;
  time_zone: string;
  enabled: number | boolean;
  next_due_at: string | Date;
  last_occurrence_at: string | Date | null;
  active_run_id: string | null;
}

interface RunRow {
  id: string;
  process_name: string;
  scheduled_occurrence_at: string | Date;
  trigger_id: string;
  phase: SyncRunClaim['phase'];
  attempts: number;
  lease_owner: string | null;
  lease_expires_at: string | Date | null;
  completed_at: string | Date | null;
}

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
      await this.execute(transaction, `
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
      `, [
        definition.processName,
        definition.sourceSystem,
        definition.eventType,
        definition.bootstrapPolicy,
        JSON.stringify(definition.recurrence),
        definition.timeZone,
        definition.enabled ? 1 : 0,
        nextDueAt.toISOString(),
      ]);
      await this.execute(transaction, `
        UPDATE sync_schedules
        SET bootstrap_policy = ?,
            revision = revision + CASE
              WHEN bootstrap_policy != ? THEN 1
              ELSE 0
            END,
            updated_at = CURRENT_TIMESTAMP
        WHERE process_name = ?
      `, [
        definition.bootstrapPolicy,
        definition.bootstrapPolicy,
        definition.processName,
      ]);
      if (shouldEngineAwaitSyncBootstrapStart({
        policy: definition.bootstrapPolicy,
        latestBootstrapRunId: (
          await transaction.sync.getLatestBootstrapRun(
            definition.processName,
          )
        )?.id,
      })) {
        const state = await this.one<{ enabled: number }>(transaction, `
          SELECT COALESCE(bootstrap_was_enabled, enabled) AS enabled
          FROM sync_schedules
          WHERE process_name = ?
        `, [definition.processName]);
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
          state.enabled,
        ]);
      }
      const bootstrapRequired =
        await transaction.sync.isBootstrapRequired(definition.processName);
      await this.execute(transaction, `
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
      `, [
        bootstrapRequired ? 1 : 0,
        bootstrapRequired ? 1 : 0,
        definition.processName,
      ]);
      return await this.loadSchedule(transaction, definition.processName);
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
    const clock = options.clock ?? (() => options.now ?? new Date());
    const now = clock();
    if (options.owner.trim().length === 0) {
      throw new Error('Schedule lease owner is required');
    }
    const leaseDurationMs = options.leaseDurationMs ?? 5 * 60_000;
    if (!Number.isFinite(leaseDurationMs) || leaseDurationMs <= 0) {
      throw new Error('Schedule lease duration must be positive');
    }
    await this.register(definition, now);
    const schedule = await this.loadScheduleOrThrow(
      this.database,
      definition.processName,
    );
    let claim: SyncRunClaim | undefined;
    if (await this.requiresBootstrap(definition.processName)) {
      return {
        status: 'BOOTSTRAP_GATED',
        processName: definition.processName,
      };
    }
    if (schedule.activeRunId !== undefined) {
      const activeRun = await this.loadRunOrThrow(
        this.database,
        schedule.activeRunId,
      );
      if (activeRun.phase === 'ACTIONS_READY') {
        return {
          status: 'DOWNSTREAM_ACTIVE',
          processName: schedule.processName,
          runId: activeRun.id,
          scheduledOccurrenceAt: activeRun.scheduled_occurrence_at,
          triggerId: activeRun.trigger_id,
        };
      }
      claim = await this.database.transaction((transaction) =>
        this.resumeActiveRun(
          transaction,
          activeRun.id,
          options.owner,
          now,
          new Date(now.getTime() + leaseDurationMs).toISOString(),
          schedule.processName,
        ));
    } else {
      claim = await this.claimDue(definition.processName, {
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

    let pollingClaim: SyncRunClaim;
    try {
      pollingClaim = await this.advancePhase(
        claim.id,
        options.owner,
        'POLLING',
        clock(),
      );
    } catch (error) {
      if (this.isLeaseLost(error)) {
        return {
          status: 'LEASE_LOST',
          processName: definition.processName,
          runId: claim.id,
        };
      }
      throw error;
    }

    const controller = new AbortController();
    const heartbeat = setInterval(() => {
      void this.renewLease(
        pollingClaim.id,
        options.owner,
        clock(),
        leaseDurationMs,
      ).catch((error: unknown) => {
        controller.abort(error);
      });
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
        await this.completeClaim(
          claim.id,
          options.owner,
          processing,
          clock(),
        );
      } catch (error) {
        if (this.isLeaseLost(error)) {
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
        !callbackFailed &&
        !(error instanceof SyncPersistenceCommandError)
      ) {
        throw error;
      }
      const safeCategory = errorCategory(error);
      const released = await this.releaseForRetry(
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
  private async claimDue(
    processName: string,
    options: ScheduleClaimOptions,
  ): Promise<SyncRunClaim | undefined> {
    const now = options.now ?? new Date();
    const leaseDurationMs = options.leaseDurationMs ?? 5 * 60_000;
    const leaseExpiresAt = new Date(
      now.getTime() + leaseDurationMs,
    ).toISOString();
    return await this.database.transaction(async (transaction) => {
      await transaction.sync.lockSyncSchedule(processName);
      const schedule = await this.loadSchedule(transaction, processName);
      const admission = evaluateEngineSyncScheduleAdmission({
        scheduleRegistered: schedule !== undefined,
        bootstrapRequired: schedule === undefined
          ? false
          : await transaction.sync.isBootstrapRequired(processName),
        enabled: schedule?.enabled ?? false,
      });
      if (
        admission !== 'ADMITTED' ||
        schedule === undefined
      ) {
        return undefined;
      }
      if (schedule.activeRunId !== undefined) {
        return await this.resumeActiveRun(
          transaction,
          schedule.activeRunId,
          options.owner,
          now,
          leaseExpiresAt,
          processName,
        );
      }
      if (new Date(schedule.nextDueAt).getTime() > now.getTime()) {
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
      const existing = await this.loadRunForOccurrence(
        transaction,
        schedule.processName,
        occurrenceAt.toISOString(),
      );
      const recovery = planEngineSyncOccurrenceRecovery({
        existingRunId: existing?.id,
        completedAt: existing === undefined
          ? undefined
          : this.completedAt(existing),
        processName: schedule.processName,
        occurrenceAt: occurrenceAt.toISOString(),
        owner: options.owner,
        now,
        leaseExpiresAt,
        nextDueAt,
      });
      return executeAsyncEngineSyncOccurrenceRecovery(recovery, {
        create: async (occurrence) =>
          this.toClaim(await this.persistOccurrence(transaction, schedule, {
            occurrenceAt: occurrence.occurrenceAt,
            sourceKind: 'schedule',
            owner: occurrence.owner,
            leaseExpiresAt: occurrence.leaseExpiresAt,
            nextDueAt: occurrence.nextDueAt,
          })),
        preserve: async (plannedSchedule) => {
          await this.execute(transaction, `
            UPDATE sync_schedules
            SET next_due_at = ?,
                active_run_id = NULL,
                lease_owner = NULL,
                lease_expires_at = NULL,
                updated_at = CURRENT_TIMESTAMP
            WHERE process_name = ?
          `, [plannedSchedule.nextDueAt, plannedSchedule.processName]);
        },
        attach: async (attachment) => {
          await this.execute(transaction, `
            UPDATE sync_schedules
            SET active_run_id = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE process_name = ?
          `, [attachment.runId, attachment.processName]);
        },
        resume: (lease) => this.resumeActiveRun(
          transaction,
          lease.runId,
          lease.owner,
          lease.now,
          lease.expiresAt,
          lease.processName,
        ),
      });
    });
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
      const changed = await this.execute(transaction, `
        UPDATE sync_runs
        SET lease_expires_at = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
          AND completed_at IS NULL
          AND lease_owner = ?
          AND lease_expires_at > ?
      `, [leaseExpiresAt, runId, owner, now.toISOString()]);
      if (changed.affectedRows !== 1) {
        throw new Error(`Cannot renew Sync Run ${runId} for owner ${owner}`);
      }
      await this.execute(transaction, `
        UPDATE sync_schedules
        SET lease_expires_at = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE active_run_id = ? AND lease_owner = ?
      `, [leaseExpiresAt, runId, owner]);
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
      const changed = await this.execute(transaction, `
        UPDATE sync_runs
        SET phase = 'PENDING_POLL',
            error_message = ?,
            lease_owner = NULL,
            lease_expires_at = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
          AND completed_at IS NULL
          AND lease_owner = ?
          AND lease_expires_at > ?
      `, [
        errorCategory(error),
        runId,
        owner,
        now.toISOString(),
      ]);
      if (changed.affectedRows !== 1) return false;
      await this.execute(transaction, `
        UPDATE sync_schedules
        SET lease_owner = NULL,
            lease_expires_at = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE active_run_id = ? AND lease_owner = ?
      `, [runId, owner]);
      return true;
    });
  }

  private async resumeActiveRun(
    database: AsyncPersistenceOperation,
    runId: string,
    owner: string,
    now: Date,
    leaseExpiresAt: string,
    processName: string,
  ): Promise<SyncRunClaim | undefined> {
    const activeRun = await this.loadRun(database, runId);
    if (activeRun === undefined) {
      throw new Error(
        `Schedule ${processName} references missing run ${runId}`,
      );
    }
    if (activeRun.phase === 'ACTIONS_READY') return undefined;
    if (
      activeRun.lease_expires_at !== null &&
      new Date(activeRun.lease_expires_at).getTime() > now.getTime()
    ) {
      return activeRun.lease_owner === owner
        ? this.toClaim(activeRun)
        : undefined;
    }
    const changed = await this.execute(database, `
      UPDATE sync_runs
      SET lease_owner = ?,
          lease_expires_at = ?,
          attempts = attempts + 1,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND completed_at IS NULL
        AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
    `, [owner, leaseExpiresAt, runId, now.toISOString()]);
    if (changed.affectedRows !== 1) return undefined;
    await this.execute(database, `
      UPDATE sync_schedules
      SET lease_owner = ?,
          lease_expires_at = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE process_name = ?
    `, [owner, leaseExpiresAt, processName]);
    return this.toClaim(
      await this.loadRunOrThrow(database, runId),
    );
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
  ): Promise<RunRow> {
    const identity = planEngineSyncOccurrenceIdentity({
      processName: schedule.processName,
      scheduledOccurrenceAt: occurrence.occurrenceAt,
      sourceKind: occurrence.sourceKind,
    });
    const trigger = await ensureAsyncOccurrenceTrigger({
      find: (sourceSystem, sourceIdentifier) => this.one<{ id: string }>(
        database,
        `
          SELECT id
          FROM triggers
          WHERE source_system = ? AND source_id = ?
        `,
        [sourceSystem, sourceIdentifier],
      ),
      insert: async (candidate) => {
        await this.execute(database, `
          INSERT INTO triggers (
            id,
            source_system,
            event_type,
            source_id,
            raw_payload,
            status,
            idempotency_key
          ) VALUES (?, ?, ?, ?, ?, 'pending', ?)
        `, [
          candidate.id,
          candidate.sourceSystem,
          candidate.eventType,
          candidate.sourceId,
          JSON.stringify(candidate.rawPayload),
          candidate.idempotencyKey,
        ]);
      },
    }, {
      sourceSystem: schedule.sourceSystem,
      eventType: schedule.eventType,
      sourceId: identity.sourceId,
      rawPayload: identity.rawPayload,
    });
    const existingRun = await this.one<{
      id: string;
      completed_at: string | Date | null;
    }>(database, `
      SELECT id, completed_at
      FROM sync_runs
      WHERE process_name = ? AND scheduled_occurrence_at = ?
    `, [schedule.processName, occurrence.occurrenceAt]);
    if (existingRun !== undefined) {
      return await this.loadRunOrThrow(database, existingRun.id);
    }
    const runId = existingRun?.id ?? randomUUID();
    await this.execute(database, `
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
    `, [
      runId,
      schedule.processName,
      occurrence.occurrenceAt,
      trigger.id,
      occurrence.owner === undefined ? 0 : 1,
      occurrence.owner ?? null,
      occurrence.leaseExpiresAt ?? null,
    ]);
    await this.execute(database, `
      UPDATE sync_schedules
      SET next_due_at = COALESCE(?, next_due_at),
          last_occurrence_at = ?,
          active_run_id = ?,
          lease_owner = ?,
          lease_expires_at = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE process_name = ?
    `, [
      occurrence.nextDueAt ?? null,
      occurrence.occurrenceAt,
      runId,
      occurrence.owner ?? null,
      occurrence.leaseExpiresAt ?? null,
      schedule.processName,
    ]);
    return await this.loadRunOrThrow(database, runId);
  }

  private async requiresBootstrap(processName: string): Promise<boolean> {
    return await this.database.sync.isBootstrapRequired(processName);
  }

  private async loadSchedule(
    database: AsyncPersistenceOperation,
    processName: string,
  ): Promise<SyncScheduleRegistration | undefined> {
    const row = await this.one<ScheduleRow>(database, `
      SELECT process_name, source_system, event_type, recurrence, time_zone,
             bootstrap_policy, enabled, next_due_at, last_occurrence_at,
             active_run_id, revision
      FROM sync_schedules
      WHERE process_name = ?
    `, [processName]);
    return row === undefined ? undefined : this.toRegistration(row);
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
  ): Promise<RunRow | undefined> {
    return await this.one<RunRow>(database, `
      SELECT id, process_name, scheduled_occurrence_at, trigger_id, phase,
             attempts, lease_owner, lease_expires_at, completed_at
      FROM sync_runs
      WHERE id = ?
    `, [runId]);
  }

  private async loadRunOrThrow(
    database: AsyncPersistenceOperation,
    runId: string,
  ): Promise<RunRow> {
    const run = await this.loadRun(database, runId);
    if (run === undefined) throw new Error(`Sync Run ${runId} does not exist`);
    return run;
  }

  private async loadRunForOccurrence(
    database: AsyncPersistenceOperation,
    processName: string,
    scheduledOccurrenceAt: string,
  ): Promise<RunRow | undefined> {
    return await this.one<RunRow>(database, `
      SELECT id, process_name, scheduled_occurrence_at, trigger_id, phase,
             attempts, lease_owner, lease_expires_at, completed_at
      FROM sync_runs
      WHERE process_name = ? AND scheduled_occurrence_at = ?
    `, [processName, scheduledOccurrenceAt]);
  }

  private async one<Row extends Record<string, unknown>>(
    database: AsyncPersistenceOperation,
    sql: string,
    parameters: readonly unknown[],
  ): Promise<Row | undefined> {
    const result = await this.execute<Row>(database, sql, parameters);
    return result.rows[0];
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

  private isLeaseLost(error: unknown): boolean {
    return error instanceof SyncPersistenceCommandError &&
      error.code === 'LEASE_LOST';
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
      enabled: row.enabled === true || row.enabled === 1,
      nextDueAt: normalizeRemoteTimestamp(row.next_due_at),
      ...(row.last_occurrence_at === null
        ? {}
        : {
            lastOccurrenceAt: normalizeRemoteTimestamp(
              row.last_occurrence_at,
            ),
          }),
      ...(row.active_run_id === null
        ? {}
        : { activeRunId: row.active_run_id }),
    };
  }

  private toClaim(row: RunRow): SyncRunClaim {
    if (row.lease_owner === null || row.lease_expires_at === null) {
      throw new Error(`Sync Run ${row.id} has no active lease`);
    }
    return {
      id: row.id,
      processName: row.process_name,
      scheduledOccurrenceAt: normalizeRemoteTimestamp(
        row.scheduled_occurrence_at,
      ),
      triggerId: row.trigger_id,
      phase: row.phase,
      attempts: row.attempts,
      leaseOwner: row.lease_owner,
      leaseExpiresAt: normalizeRemoteTimestamp(row.lease_expires_at),
    };
  }

  private completedAt(row: RunRow): string | null {
    return row.completed_at === null
      ? null
      : normalizeRemoteTimestamp(row.completed_at);
  }

  private assertTimeZone(timeZone: string): void {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date());
    } catch (error) {
      throw new Error(`Invalid IANA time zone "${timeZone}"`, { cause: error });
    }
  }
}
