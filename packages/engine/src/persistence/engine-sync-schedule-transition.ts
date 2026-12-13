// SPDX-License-Identifier: Apache-2.0
import type {
  ManualSyncRunRequest,
  SyncPersistenceBootstrapInspection,
  RequestManualSyncRunInput,
} from '../contracts/sync-persistence.js';
import type { SyncScheduleRegistration } from '../contracts/sync-schedule.js';
import type {
  SyncScheduleStorageSnapshot,
} from './sync-storage-capabilities.js';

type EngineSyncScheduleTransitionMethod<Result> = Result | Promise<Result>;
type ManualRunRejectionReason =
  Extract<ManualSyncRunRequest, { accepted: false }>['reason'];

export type EngineSyncScheduleAdmission =
  | 'ADMITTED'
  | 'SCHEDULE_NOT_REGISTERED'
  | 'BOOTSTRAP_REQUIRED'
  | 'SCHEDULE_DISABLED'
  | 'ACTIVE_RUN'
  | 'OCCURRENCE_EXISTS';

export interface EngineSyncScheduleIntent {
  readonly bootstrapWasEnabled: boolean | null;
  readonly enabled: boolean;
  readonly revisionIncrement: 0 | 1;
}

export interface EngineSyncOccurrenceIdentity {
  readonly sourceId: string;
  readonly rawPayload: {
    readonly processName: string;
    readonly scheduledOccurrenceAt: string;
    readonly manual?: true;
  };
}

export function engineSyncScheduleRegistrationFromStorage(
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

export function evaluateEngineSyncScheduleAdmission(input: {
  readonly scheduleRegistered: boolean;
  readonly bootstrapRequired: boolean;
  readonly enabled: boolean;
  readonly activeRunId?: string;
  readonly existingRunId?: string;
}): EngineSyncScheduleAdmission {
  if (!input.scheduleRegistered) return 'SCHEDULE_NOT_REGISTERED';
  if (input.bootstrapRequired) return 'BOOTSTRAP_REQUIRED';
  if (!input.enabled) return 'SCHEDULE_DISABLED';
  if (input.activeRunId !== undefined) return 'ACTIVE_RUN';
  if (input.existingRunId !== undefined) return 'OCCURRENCE_EXISTS';
  return 'ADMITTED';
}

export interface EngineSyncScheduleAdmissionTransitionEffects<Result> {
  admit(): EngineSyncScheduleTransitionMethod<Result>;
  reject(admission: Exclude<
    EngineSyncScheduleAdmission,
    'ADMITTED'
  >): EngineSyncScheduleTransitionMethod<Result>;
}

export function executeEngineSyncScheduleAdmissionTransition<Result>(
  input: Parameters<typeof evaluateEngineSyncScheduleAdmission>[0],
  effects: EngineSyncScheduleAdmissionTransitionEffects<Result>,
): Result | Promise<Result> {
  const admission = evaluateEngineSyncScheduleAdmission(input);
  return admission === 'ADMITTED'
    ? effects.admit()
    : effects.reject(admission);
}

export function planEngineSyncScheduleIntent(input: {
  readonly bootstrapRequired: boolean;
  readonly currentEnabled: boolean;
  readonly storedBootstrapIntent: boolean | null;
  readonly requestedEnabled: boolean;
}): EngineSyncScheduleIntent {
  const previousIntent =
    input.storedBootstrapIntent ?? input.currentEnabled;
  return {
    bootstrapWasEnabled: input.bootstrapRequired
      ? input.requestedEnabled
      : null,
    enabled: input.bootstrapRequired ? false : input.requestedEnabled,
    revisionIncrement: previousIntent === input.requestedEnabled ? 0 : 1,
  };
}

export function planEngineSyncOccurrenceIdentity(input: {
  readonly processName: string;
  readonly scheduledOccurrenceAt: string;
  readonly sourceKind: 'schedule' | 'manual';
}): EngineSyncOccurrenceIdentity {
  const manual = input.sourceKind === 'manual';
  return {
    sourceId:
      `${input.sourceKind}:${input.processName}:` +
      input.scheduledOccurrenceAt,
    rawPayload: {
      processName: input.processName,
      scheduledOccurrenceAt: input.scheduledOccurrenceAt,
      ...(manual ? { manual: true } : {}),
    },
  };
}

export function shouldEngineAwaitSyncBootstrapStart(input: {
  readonly policy: 'none' | 'required-once';
  readonly latestBootstrapRunId: string | undefined;
}): boolean {
  return input.policy === 'required-once' &&
    input.latestBootstrapRunId === undefined;
}

export interface SyncEngineSyncScheduleIntentTransitionEffects<Result> {
  apply(intent: EngineSyncScheduleIntent): Result;
}

export interface AsyncEngineSyncScheduleIntentTransitionEffects<Result> {
  apply(intent: EngineSyncScheduleIntent): EngineSyncScheduleTransitionMethod<
    Result
  >;
}

export function executeSyncEngineSyncScheduleIntentTransition<Result>(
  input: Parameters<typeof planEngineSyncScheduleIntent>[0],
  effects: SyncEngineSyncScheduleIntentTransitionEffects<Result>,
): Result {
  return effects.apply(planEngineSyncScheduleIntent(input));
}

export async function executeAsyncEngineSyncScheduleIntentTransition<Result>(
  input: Parameters<typeof planEngineSyncScheduleIntent>[0],
  effects: AsyncEngineSyncScheduleIntentTransitionEffects<Result>,
): Promise<Result> {
  return await effects.apply(planEngineSyncScheduleIntent(input));
}

export interface SyncEngineSyncScheduleBootstrapTransitionEffects<Result> {
  latestBootstrapRunId(): string | undefined;
  createAwaitingBootstrap(): void;
  bootstrapRequired(): boolean;
  applyBootstrapGate(required: boolean): Result;
}

export interface AsyncEngineSyncScheduleBootstrapTransitionEffects<Result> {
  latestBootstrapRunId(): EngineSyncScheduleTransitionMethod<
    string | undefined
  >;
  createAwaitingBootstrap(): EngineSyncScheduleTransitionMethod<void>;
  bootstrapRequired(): EngineSyncScheduleTransitionMethod<boolean>;
  applyBootstrapGate(required: boolean): EngineSyncScheduleTransitionMethod<
    Result
  >;
}

export function executeSyncEngineSyncScheduleBootstrapTransition<Result>(
  input: {
    readonly policy: 'none' | 'required-once';
  },
  effects: SyncEngineSyncScheduleBootstrapTransitionEffects<Result>,
): Result {
  const latestBootstrapRunId = effects.latestBootstrapRunId();
  if (shouldEngineAwaitSyncBootstrapStart({
    policy: input.policy,
    latestBootstrapRunId,
  })) {
    effects.createAwaitingBootstrap();
  }
  const required = effects.bootstrapRequired();
  return effects.applyBootstrapGate(required);
}

export async function executeAsyncEngineSyncScheduleBootstrapTransition<Result>(
  input: {
    readonly policy: 'none' | 'required-once';
  },
  effects: AsyncEngineSyncScheduleBootstrapTransitionEffects<Result>,
): Promise<Result> {
  if (shouldEngineAwaitSyncBootstrapStart({
    policy: input.policy,
    latestBootstrapRunId: await effects.latestBootstrapRunId(),
  })) {
    await effects.createAwaitingBootstrap();
  }
  return await effects.applyBootstrapGate(
    await effects.bootstrapRequired(),
  );
}

export interface EngineSyncManualRunOccurrence {
  readonly processName: string;
  readonly scheduledOccurrenceAt: string;
  readonly sourceSystem: string;
  readonly eventType: string;
  readonly identity: EngineSyncOccurrenceIdentity;
}

export interface SyncEngineSyncManualRunAdmissionTransitionEffects {
  create(occurrence: EngineSyncManualRunOccurrence): {
    readonly runId: string;
    readonly triggerId: string;
  };
}

export interface AsyncEngineSyncManualRunAdmissionTransitionEffects {
  create(occurrence: EngineSyncManualRunOccurrence):
    EngineSyncScheduleTransitionMethod<{
      readonly runId: string;
      readonly triggerId: string;
    }>;
}

interface EngineSyncManualRunAdmissionInput
  extends Pick<RequestManualSyncRunInput, 'processName'> {
  readonly requestedAt?: Date;
  readonly schedule: {
    readonly enabled: boolean;
    readonly activeRunId?: string;
    readonly sourceSystem: string;
    readonly eventType: string;
  } | undefined;
  readonly bootstrapRequired: boolean;
  readonly existingRunId?: string;
}

export function executeSyncEngineSyncManualRunAdmissionTransition(
  input: EngineSyncManualRunAdmissionInput,
  effects: SyncEngineSyncManualRunAdmissionTransitionEffects,
): ManualSyncRunRequest {
  const plan = planEngineSyncManualRunAdmission(input);
  if (plan.kind === 'REJECTED') return plan.result;
  const created = effects.create(plan.occurrence);
  return acceptedManualRun(plan.occurrence, created);
}

export async function executeAsyncEngineSyncManualRunAdmissionTransition(
  input: EngineSyncManualRunAdmissionInput,
  effects: AsyncEngineSyncManualRunAdmissionTransitionEffects,
): Promise<ManualSyncRunRequest> {
  const plan = planEngineSyncManualRunAdmission(input);
  if (plan.kind === 'REJECTED') return plan.result;
  return acceptedManualRun(
    plan.occurrence,
    await effects.create(plan.occurrence),
  );
}

type EngineSyncManualRunAdmissionPlan =
  | {
      readonly kind: 'REJECTED';
      readonly result: Extract<ManualSyncRunRequest, { accepted: false }>;
    }
  | {
      readonly kind: 'CREATE';
      readonly occurrence: EngineSyncManualRunOccurrence;
    };

function planEngineSyncManualRunAdmission(
  input: EngineSyncManualRunAdmissionInput,
): EngineSyncManualRunAdmissionPlan {
  const rejection = engineManualSyncRunRejection({
    scheduleRegistered: input.schedule !== undefined,
    bootstrapRequired: input.bootstrapRequired,
    enabled: input.schedule?.enabled ?? false,
    activeRunId: input.schedule?.activeRunId,
    existingRunId: input.existingRunId,
  });
  if (rejection !== undefined) {
    return {
      kind: 'REJECTED',
      result: {
        accepted: false,
        status: 'REJECTED',
        processName: input.processName,
        reason: rejection,
        ...(rejection === 'ACTIVE_RUN' &&
          input.schedule?.activeRunId !== undefined
          ? { activeRunId: input.schedule.activeRunId }
          : {}),
        ...(rejection === 'OCCURRENCE_EXISTS' &&
          input.existingRunId !== undefined
          ? { existingRunId: input.existingRunId }
          : {}),
      },
    };
  }
  const schedule = input.schedule;
  if (schedule === undefined) {
    throw new Error('Manual Sync Schedule state was unexpectedly missing');
  }
  const scheduledOccurrenceAt =
    (input.requestedAt ?? new Date()).toISOString();
  return {
    kind: 'CREATE',
    occurrence: {
      processName: input.processName,
      scheduledOccurrenceAt,
      sourceSystem: schedule.sourceSystem,
      eventType: schedule.eventType,
      identity: planEngineSyncOccurrenceIdentity({
        processName: input.processName,
        scheduledOccurrenceAt,
        sourceKind: 'manual',
      }),
    },
  };
}

function engineManualSyncRunRejection(input: {
  readonly scheduleRegistered: boolean;
  readonly bootstrapRequired: boolean;
  readonly enabled: boolean;
  readonly activeRunId: string | undefined;
  readonly existingRunId: string | undefined;
}): ManualRunRejectionReason | undefined {
  const admission = evaluateEngineSyncScheduleAdmission(input);
  return admission === 'ADMITTED' ? undefined : admission;
}

function acceptedManualRun(
  occurrence: EngineSyncManualRunOccurrence,
  created: {
    readonly runId: string;
    readonly triggerId: string;
  },
): Extract<ManualSyncRunRequest, { accepted: true }> {
  return {
    accepted: true,
    status: 'ACCEPTED',
    processName: occurrence.processName,
    runId: created.runId,
    triggerId: created.triggerId,
    scheduledOccurrenceAt: occurrence.scheduledOccurrenceAt,
  };
}


export function resolveEngineSyncBootstrapScheduleRestoration(input: {
  readonly storedBootstrapIntent: boolean | null;
  readonly scheduleWasEnabledBeforeBootstrap: boolean | undefined;
  readonly currentEnabled: boolean;
}): boolean {
  return input.storedBootstrapIntent ??
    input.scheduleWasEnabledBeforeBootstrap ??
    input.currentEnabled;
}

export function engineSyncBootstrapRequired(input: {
  readonly policy: 'none' | 'required-once' | undefined;
  readonly latestStatus: SyncPersistenceBootstrapInspection['phase'] | undefined;
  readonly hasActiveRun: boolean;
  readonly hasSuccessfulRun: boolean;
}): boolean {
  if (input.latestStatus === 'AWAITING_START') {
    return input.policy === 'required-once';
  }
  if (input.hasActiveRun) return true;
  if (input.policy !== 'required-once') return false;
  return !input.hasSuccessfulRun;
}
