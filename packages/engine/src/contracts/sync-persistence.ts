// SPDX-License-Identifier: Apache-2.0
import type { MappingIntent } from './process-reaction.js';
import { z, type ZodType } from 'zod';
import type { ActionOperation } from './action-operation.js';
import type {
  DesireActionIdentity,
  DesireObservation,
  DesireObservationResult,
} from './desire-generation.js';
import type {
  BoundEntityPersistenceRegistry,
} from './entity-persistence.js';
import type {
  SyncRecurrence,
  SyncScheduleDefinition,
  SyncScheduleRegistration,
  SyncRunClaim,
} from './sync-schedule.js';
import { syncRecurrenceSchema } from './sync-schedule.js';

export interface PollingRecord {
  id: string;
  externalId: string;
  identifier: string | null;
  mappingExternalIdAliases: readonly string[];
  identityProjection: Readonly<Record<string, unknown>>;
  transferProjection: Readonly<Record<string, unknown>>;
  sourceRepresentation: unknown;
  observationMetadata: Readonly<Record<string, unknown>>;
}

export type PollingCheckpoint = unknown;

export interface NormalizedPollingDiagnostic {
  readonly classification: 'retryable' | 'terminal';
  readonly httpStatus?: number;
  readonly reason?: string;
  readonly retryHintMs?: number;
  readonly delaySource?: 'server' | 'vendor' | 'fallback';
  readonly nextAttemptAt?: string;
}

export class PollingRetryError extends Error {
  public override readonly name = 'PollingRetryError';

  public constructor(
    public readonly diagnostic: NormalizedPollingDiagnostic,
    message = diagnostic.reason ?? 'Polling requires retry',
    public readonly alreadyRecorded = false,
  ) {
    super(message);
  }
}

export interface PollingPage<TRecord = PollingRecord> {
  readonly records: readonly TRecord[];
  readonly nextCheckpoint?: PollingCheckpoint;
  readonly diagnostics?: NormalizedPollingDiagnostic;
}

export interface PollingDriver<TRecord = PollingRecord> {
  pollPage(
    checkpoint?: PollingCheckpoint,
  ): PollingPage<TRecord> | Promise<PollingPage<TRecord>>;
}

function isAsyncSyncPersistenceContributionPlanIterator(
  value: unknown,
): value is AsyncGenerator<
  SyncPersistenceContributionEffect,
  SyncPersistenceContributionOutcome,
  SyncPersistenceContributionEffectResult
> {
  return (
    typeof value === 'object' &&
    value !== null &&
    Symbol.asyncIterator in value &&
    typeof (value as Partial<AsyncGenerator>).next === 'function'
  );
}

export interface PollingSystemRegistration {
  readonly id: string;
  readonly name: string;
  readonly connectionType: string;
}

export interface PollingEntityRegistration {
  readonly id: string;
  readonly name: string;
  readonly schema: unknown;
}

export type ReconciliationState =
  | 'UNMAPPED'
  | 'PENDING_MANUAL_REVIEW'
  | 'MAPPED';

export interface PersistedSyncLog {
  id: string;
  system_id: string;
  external_id: string;
  identifier: string | null;
  payload: string;
  transfer_projection: string;
  observation_metadata?: string | null;
  polling_run_id: string;
}

export interface ReconciliationMappingUpdate {
  log: PersistedSyncLog;
  internalId: string;
  state: ReconciliationState;
}

export interface ReconciliationDesiredProjection {
  log: PersistedSyncLog;
  internalId: string;
  targetSystemId: string;
  projection: Readonly<Record<string, unknown>>;
  deliveredProjection?: Readonly<Record<string, unknown>>;
  sourcePresent: boolean;
  desireGeneration?: number;
}

export class SyncBootstrapInspectionError extends Error {
  public override readonly name = 'SyncBootstrapInspectionError';
}

export type SyncBootstrapOutcome =
  | 'AUTO_MATCH'
  | 'PLANNED_CREATE'
  | 'UNMANAGED'
  | 'PENDING_MANUAL_REVIEW';

export interface SyncBootstrapRecordOutcome {
  systemId: string;
  externalId: string;
  outcome: SyncBootstrapOutcome;
  reason: string;
  candidateIds: string[];
}

export interface SyncBootstrapCounts {
  total: number;
  autoMatches: number;
  plannedCreates: number;
  unmanaged: number;
  pendingManualReview: number;
}

export type SyncBootstrapReviewDecision =
  | 'APPROVE_MAPPING'
  | 'REJECT_PAIRING'
  | 'CLASSIFY_TARGET_ONLY'
  | 'ACCEPT_PROPOSAL';

export interface SyncBootstrapReviewContext {
  bootstrapRunId: string;
  expectedSourcePollingRunId: string;
  expectedTargetPollingRunId: string;
  reviewer: string;
  reason: string;
}

export interface SyncBootstrapPairing {
  sourceSystemRecordId: string;
  targetSystemRecordId: string;
}

export interface ApproveBootstrapMappingInput
  extends SyncBootstrapReviewContext, SyncBootstrapPairing {}

export interface ClassifyBootstrapTargetOnlyInput
  extends SyncBootstrapReviewContext {
  targetSystemRecordId: string;
  classification: 'UNMANAGED';
}

export interface ActivateBootstrapReviewInput
  extends SyncBootstrapReviewContext {
  maximumSnapshotAgeMs: number;
  now?: Date;
}

export interface AcceptSyncBootstrapProposalsInput
  extends SyncBootstrapReviewContext {
  processName: string;
  expectedRevision: string;
  now?: Date;
}

export interface SyncBootstrapProposalAcceptanceCounts {
  autoMatches: number;
  plannedCreates: number;
  oneCandidateMappings: number;
  unmanaged: number;
}

export interface SyncBootstrapProposalAcceptanceResult
  extends SyncPersistenceBootstrapInspection {
  reviewer: string;
  reason: string;
  acceptedAt: string;
  acceptedProposalGroupCount: number;
  acceptedCounts: SyncBootstrapProposalAcceptanceCounts;
  userDecidedSkipCount: number;
  ambiguousSkipCount: number;
}

export interface ActivatedBootstrapReview {
  bootstrapRunId: string;
  status: 'SUCCESS';
  sourcePollingRunId: string;
  targetPollingRunId: string;
}

export type SyncBootstrapDeliveryStatus = 'PENDING' | 'SUCCESS' | 'FAILED';

export interface SyncBootstrapActivationRecordResult {
  triggerId: string;
  actionCount: number;
  deliveryStatus: SyncBootstrapDeliveryStatus;
}

export interface SyncBootstrapActivationResult
  extends ActivatedBootstrapReview, SyncBootstrapActivationRecordResult {}

export interface SyncBootstrapActivationProcess {
  processName: string;
  activate(
    input: ActivateBootstrapReviewInput,
  ): Promise<SyncBootstrapActivationResult>;
}

export interface SyncBootstrapActivationRecord {
  sourceSystemRecordId: string;
  sourcePayload: Record<string, unknown>;
  desiredProjection: Record<string, unknown>;
  targetSystemRecordId?: string;
  deliveredProjection?: Record<string, unknown>;
  sourcePollingRunId: string;
  targetPollingRunId: string;
}

export interface SyncBootstrapActivationPlan {
  sourceSystemId: string;
  targetSystemId: string;
  entityId: string;
  records: SyncBootstrapActivationRecord[];
}

export interface SyncBootstrapActivationAction {
  actionIndex: number;
  targetSystem: string;
  transformedPayload: unknown;
  operation: string;
  targetId?: string;
  mappingIntent?: MappingIntent;
  dependencyActionIndexes?: readonly number[];
}

export interface TriggerProvenance {
  sourceSystem: string;
  eventType: string;
  sourceId: string;
}

export interface RecordSyncBootstrapActivationInput extends TriggerProvenance {
  transactionId: string;
  actions: readonly SyncBootstrapActivationAction[];
  payload: unknown;
}

export interface SyncBootstrapReport {
  bootstrapRunId: string;
  processName: string;
  sourceSystemId: string;
  targetSystemId: string;
  syncRunId: string;
  sourcePollingRunId: string;
  targetPollingRunId: string;
  status: 'SUCCESS' | 'PARTIAL';
  records: SyncBootstrapRecordOutcome[];
  counts: SyncBootstrapCounts;
}

export interface SyncBootstrapRefreshInput {
  bootstrapRunId: string;
  snapshot: 'source' | 'target';
}

export interface SyncBootstrapRefreshProcess {
  processName: string;
  refresh(input: SyncBootstrapRefreshInput): Promise<SyncBootstrapReport>;
}

export interface PersistedSyncBootstrapRun {
  id: string;
  syncRunId: string;
  status:
    | 'AWAITING_START'
    | 'BOOTSTRAPPING'
    | 'AWAITING_REVIEW'
    | 'AWAITING_ACTIVATION'
    | 'SUCCESS'
    | 'FAILED';
}

export interface PersistedSyncBootstrapSnapshots {
  sourcePollingRunId: string;
  targetPollingRunId: string;
}

export interface SyncBootstrapInspectionRun {
  id: string;
  processName: string;
  status:
    | 'AWAITING_START'
    | 'BOOTSTRAPPING'
    | 'AWAITING_REVIEW'
    | 'AWAITING_ACTIVATION'
    | 'SUCCESS'
    | 'FAILED';
  syncRunId: string;
  startedAt: string;
  completedAt: string | undefined;
  errorMessage: string | undefined;
  sourceSystemId: string;
  targetSystemId: string | undefined;
  sourceSnapshotId: string | undefined;
  targetSnapshotId: string | undefined;
  scheduleWasEnabled: boolean | undefined;
  deliveryStatus?: SyncBootstrapDeliveryStatus;
  triggerId?: string;
  actionCount?: number;
  actionCounts?: SyncBootstrapActionCounts;
}

export interface SyncBootstrapActionCounts {
  pending: number;
  processing: number;
  success: number;
  failed: number;
}

export interface SyncBootstrapInspectionReviewCounts {
  current: number;
  open: number;
  resolved: number;
}

export interface SyncBootstrapInspectionReviewCase {
  caseId: string;
  bootstrapRunId: string;
  systemId: string;
  externalId: string;
  reason: string;
  outcome: string | undefined;
  state: 'OPEN' | 'RESOLVED';
  candidateRecordIds: string[];
  snapshotStatus: 'CURRENT';
  proposalKind: string;
}

export interface SyncBootstrapInspectionSchedule {
  enabled: boolean;
  nextDueAt: string;
}

export interface BeginSyncBootstrapInput {
  bootstrapRunId: string;
  processName: string;
  sourceSystemId: string;
  targetSystemId: string;
  entityId: string;
  syncRunId: string;
}

export interface RecordSyncProcessInput extends TriggerProvenance {
  transactionId: string;
  payload: unknown;
  createTrigger: boolean;
}

export interface CompleteSyncProcessInput {
  transactionId: string;
}

export interface BootstrapMappingDecisionResult
  extends SyncBootstrapPairing {
  resolvedCaseCount: number;
  remainingPairings: SyncBootstrapPairing[];
}

export interface BeginSyncBootstrapCommand extends BeginSyncBootstrapInput {
  kind: 'BEGIN_BOOTSTRAP';
}

export interface SyncBootstrapCommandContext {
  processName: string;
  bootstrapRunId: string;
  expectedRevision: string;
}

export interface FailSyncBootstrapCommand
  extends SyncBootstrapCommandContext {
  kind: 'FAIL_BOOTSTRAP';
  message: string;
}

export interface StartSyncBootstrapCommand
  extends SyncBootstrapCommandContext {
  kind: 'START_BOOTSTRAP';
}

export interface CompleteSyncBootstrapCommand
  extends SyncBootstrapCommandContext {
  kind: 'COMPLETE_BOOTSTRAP';
  report: SyncBootstrapReport;
}

export interface ActivateSyncBootstrapCommand
  extends ActivateBootstrapReviewInput, SyncBootstrapCommandContext {
  kind: 'ACTIVATE_BOOTSTRAP';
}

export interface RefreshSyncBootstrapCommand
  extends SyncBootstrapCommandContext {
  kind: 'REFRESH_BOOTSTRAP';
  snapshot: 'source' | 'target';
}

export interface ReviewSyncBootstrapPairingCommand
  extends Omit<ApproveBootstrapMappingInput, 'bootstrapRunId'>,
    SyncBootstrapCommandContext {
  kind:
    | 'APPROVE_BOOTSTRAP_PAIRING'
    | 'REJECT_BOOTSTRAP_PAIRING';
}

export interface ClassifySyncBootstrapTargetOnlyCommand
  extends Omit<ClassifyBootstrapTargetOnlyInput, 'bootstrapRunId'>,
    SyncBootstrapCommandContext {
  kind: 'CLASSIFY_BOOTSTRAP_TARGET_ONLY';
}

export interface AcceptSyncBootstrapProposalsCommand
  extends Omit<AcceptSyncBootstrapProposalsInput, 'bootstrapRunId'>,
    SyncBootstrapCommandContext {
  kind: 'ACCEPT_BOOTSTRAP_PROPOSALS';
}

export type ResolvedSyncBootstrapOperatorReviewDecision =
  | {
      decision: 'APPROVE' | 'REJECT';
      sourceSystemRecordId: string;
      targetSystemRecordId: string;
    }
  | {
      decision: 'CLASSIFY';
      targetSystemRecordId: string;
      classification: 'UNMANAGED';
    };

export type ResolvedSyncBootstrapOperatorCommand =
  | (SyncBootstrapCommandContext & {
      kind: 'START';
    })
  | (SyncBootstrapCommandContext & {
      kind: 'REFRESH';
      snapshot: 'source' | 'target';
    })
  | (SyncBootstrapCommandContext &
      Omit<SyncBootstrapReviewContext, 'bootstrapRunId'> &
      ResolvedSyncBootstrapOperatorReviewDecision & {
        kind: 'REVIEW';
      })
  | (SyncBootstrapCommandContext &
      Omit<
        AcceptSyncBootstrapProposalsInput,
        'bootstrapRunId' | 'processName' | 'expectedRevision'
      > & {
        kind: 'APPROVE_ALL';
      })
  | (SyncBootstrapCommandContext &
      Omit<ActivateBootstrapReviewInput, 'bootstrapRunId'> & {
        kind: 'ACTIVATE';
      });

export type SyncBootstrapOperatorPersistenceResult =
  | {
      kind: 'START' | 'REVIEW' | 'ACTIVATE';
      inspection: SyncPersistenceBootstrapInspection;
    }
  | {
      kind: 'REFRESH';
      inspection: SyncPersistenceBootstrapRefreshInspection;
    }
  | {
      kind: 'APPROVE_ALL';
      inspection: SyncBootstrapProposalAcceptanceResult;
    };

interface BeginPollingCommand {
  kind: 'BEGIN_POLLING';
  pollingRunId: string;
  systemId: string;
  entityId: string;
}

interface CompletePollingCommand {
  kind: 'COMPLETE_POLLING';
  pollingRunId: string;
  systemId: string;
  entityId: string;
  syncRunId: string;
  records: readonly PollingRecord[];
  options?: { preserveMappings?: boolean };
}

export interface AcquirePollingInput {
  pollingRunId: string;
  system: PollingSystemRegistration;
  entity: PollingEntityRegistration;
  syncRunId: string;
  failureName: string;
  loadRecords(): Promise<readonly PollingRecord[]>;
  loadPage?(
    checkpoint?: PollingCheckpoint,
  ): Promise<PollingPage>;
  emptySnapshotMessage: string;
  allowEmptySnapshot?: boolean;
  preserveMappings?: boolean;
}

export interface BeginReconciliationCommand {
  kind: 'BEGIN_RECONCILIATION';
  reconciliationRunId: string;
  syncRunId?: string;
  pollingRunId?: string;
  sourceSystemId: string;
  targetSystemId: string;
  entityId: string;
}

export interface CompleteReconciliationCommand {
  kind: 'COMPLETE_RECONCILIATION';
  reconciliationRunId: string;
  result: {
    matchedCount: number;
    unmappedCount: number;
    pendingManualReviewCount: number;
    status: 'SUCCESS' | 'PARTIAL';
    policySatisfied: boolean;
  };
}

export type SyncPersistenceContributionKind =
  | 'APPLY_SYNC_RECONCILIATION_CONTRIBUTION'
  | 'APPLY_SYNC_PROCESS_CONTRIBUTION'
  | 'APPLY_SYNC_FINALIZATION_CONTRIBUTION';

export interface ApplySyncContributionCommand<Input = unknown> {
  kind: SyncPersistenceContributionKind;
  occurrenceId: string;
  contribution: string;
  input: Input;
}

export interface SyncPersistenceContributionOutcome {
  state: string;
  invariant: Readonly<Record<string, unknown>>;
  effects?: {
    completeReconciliation?: {
      reconciliationRunId: string;
      result: CompleteReconciliationCommand['result'];
    };
    recordSyncProcess?: Omit<RecordSyncProcessCommand, 'kind'>;
  };
}

export interface SyncPersistenceContributionPlan {
  beginReconciliation?: Omit<BeginReconciliationCommand, 'kind'>;
  finalizeDesiredAbsence?: Omit<FinalizeDesiredAbsenceCommand, 'kind'>;
}

const syncPersistenceContributionRegistrationBrand = Symbol.for(
  '@niceandjunky/bridgekit-engine:SyncPersistenceContributionRegistration',
);

export interface SyncPersistenceContributionRegistration {
  readonly [syncPersistenceContributionRegistrationBrand]: true;
  readonly kind: SyncPersistenceContributionKind;
  readonly name: string;
  plan(input: unknown): SyncPersistenceContributionPlan;
  apply(input: unknown): SyncPersistenceContributionExecution;
}

export interface SyncPersistenceContributionContext {
  readonly sync: SyncPersistenceModule;
  readonly entities: BoundEntityPersistenceRegistry;
}

export type SyncPersistenceContributionsFactory = (
  context: SyncPersistenceContributionContext,
) => SyncPersistenceContributions;

export function composeSyncPersistenceContributionFactories(
  factories: readonly SyncPersistenceContributionsFactory[],
): SyncPersistenceContributionsFactory {
  return (context) => {
    const contributions = factories.map((factory) =>
      factory(context));
    const bootstrapActivations = contributions.flatMap((composition) => {
      const contribution = composition.bootstrapActivation;
      return contribution === undefined ? [] : [contribution];
    });
    const bootstrapRefreshes = contributions.flatMap((composition) => {
      const contribution = composition.bootstrapRefresh;
      return contribution === undefined ? [] : [contribution];
    });
    if (bootstrapActivations.length > 1 || bootstrapRefreshes.length > 1) {
      throw new Error(
        'Only one Sync Bootstrap contribution may be registered per role',
      );
    }
    return {
      ...(bootstrapActivations[0] === undefined
        ? {}
        : { bootstrapActivation: bootstrapActivations[0] }),
      ...(bootstrapRefreshes[0] === undefined
        ? {}
        : { bootstrapRefresh: bootstrapRefreshes[0] }),
      contributions: contributions.flatMap(
        (composition) => composition.contributions ?? [],
      ),
    };
  };
}

export type SyncPersistenceContributionEffect =
  | (Omit<RecordDesireObservationCommand, 'kind'> & {
      effect: 'observeDesire';
    })
  | (Omit<MarkDesiredProjectionsAbsentCommand, 'kind'> & {
      effect: 'markDesiredProjectionsAbsent';
    })
  | (Omit<UpsertDesiredProjectionCommand, 'kind'> & {
      effect: 'upsertDesiredProjection';
    })
  | (Omit<UpsertReconciliationMappingCommand, 'kind'> & {
      effect: 'upsertReconciliationMapping';
    })
  | (Omit<ReplaceReconciliationMappingCommand, 'kind'> & {
      effect: 'replaceReconciliationMapping';
    })
  | (Omit<ArchiveSupersededReconciliationMappingsCommand, 'kind'> & {
      effect: 'archiveSupersededReconciliationMappings';
    })
  | (Omit<MarkSyncLogsStateCommand, 'kind'> & {
      effect: 'markSyncLogsState';
    })
  | (Omit<ReplaceMappingCommand, 'kind'> & {
      effect: 'replaceMapping';
    });

export type SyncPersistenceContributionEffectResult =
  | SyncPersistenceDesireObservationResult
  | SyncPersistenceAbsentProjectionsResult
  | SyncPersistenceOccurrenceResult;

export type SyncPersistenceContributionPlanIterator = Generator<
  SyncPersistenceContributionEffect,
  | SyncPersistenceContributionOutcome
  | Promise<SyncPersistenceContributionOutcome>,
  SyncPersistenceContributionEffectResult
>;

export type SyncPersistenceContributionExecution =
  | SyncPersistenceContributionOutcome
  | Promise<SyncPersistenceContributionOutcome>
  | SyncPersistenceContributionPlanIterator
  | AsyncGenerator<
      SyncPersistenceContributionEffect,
      SyncPersistenceContributionOutcome,
      SyncPersistenceContributionEffectResult
    >;

export interface SyncPersistenceContributionDefinition<
  Input,
  State extends string,
  Invariant extends Readonly<Record<string, unknown>>,
> {
  kind: SyncPersistenceContributionKind;
  name: string;
  inputSchema: ZodType<Input>;
  outcomeSchema: ZodType<{
    state: State;
    invariant: Invariant;
    effects?: SyncPersistenceContributionOutcome['effects'];
  }>;
  plan?(input: Input): SyncPersistenceContributionPlan;
  verify(input: Input, outcome: {
    state: State;
    invariant: Invariant;
    effects?: SyncPersistenceContributionOutcome['effects'];
  }): void | Promise<void>;
  contribute(input: Input):
    | {
        state: State;
        invariant: Invariant;
        effects?: SyncPersistenceContributionOutcome['effects'];
      }
    | Generator<
        SyncPersistenceContributionEffect,
        {
          state: State;
          invariant: Invariant;
          effects?: SyncPersistenceContributionOutcome['effects'];
        },
        SyncPersistenceContributionEffectResult
      >
    | Promise<{
        state: State;
        invariant: Invariant;
        effects?: SyncPersistenceContributionOutcome['effects'];
      }>
    | AsyncGenerator<
        SyncPersistenceContributionEffect,
        {
          state: State;
          invariant: Invariant;
          effects?: SyncPersistenceContributionOutcome['effects'];
        },
        SyncPersistenceContributionEffectResult
      >;
}

export interface SyncPersistenceContribution<Input>
  extends SyncPersistenceContributionRegistration {
  apply(input: Input): SyncPersistenceContributionExecution;
}

export function defineSyncPersistenceContribution<
  Input,
  State extends string,
  Invariant extends Readonly<Record<string, unknown>>,
>(
  definition: SyncPersistenceContributionDefinition<Input, State, Invariant>,
): SyncPersistenceContribution<Input> {
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(definition.name)) {
    throw new Error(
      `Sync contribution name ${JSON.stringify(definition.name)} is invalid`,
    );
  }
  return {
    [syncPersistenceContributionRegistrationBrand]: true,
    kind: definition.kind,
    name: definition.name,
    plan: (input) => definition.plan?.(definition.inputSchema.parse(input)) ?? {},
    apply: (input) => {
      const parsedInput = definition.inputSchema.parse(input);
      const verifyOutcome = async (
        contributionOutcome: {
          state: State;
          invariant: Invariant;
          effects?: SyncPersistenceContributionOutcome['effects'];
        },
      ): Promise<SyncPersistenceContributionOutcome> => {
        const outcome = definition.outcomeSchema.parse(contributionOutcome);
        await definition.verify(parsedInput, outcome);
        return outcome;
      };
      const contribution = definition.contribute(parsedInput);
      if (isAsyncSyncPersistenceContributionPlanIterator(contribution)) {
        return (async function* () {
          const outcome = yield* contribution;
          return verifyOutcome(outcome);
        })();
      }
      if (!isSyncPersistenceContributionPlanIterator(contribution)) {
        return Promise.resolve(contribution).then(verifyOutcome);
      }
      return (function* () {
        const outcome = yield* contribution;
        return verifyOutcome(outcome);
      })();
    },
  };
}

function isSyncPersistenceContributionPlanIterator(
  value: unknown,
): value is SyncPersistenceContributionPlanIterator {
  return (
    typeof value === 'object' &&
    value !== null &&
    Symbol.iterator in value &&
    typeof (value as Partial<Generator>).next === 'function'
  );
}

export function isSyncPersistenceContributionRegistration(
  value: unknown,
): value is SyncPersistenceContributionRegistration {
  if (
    typeof value !== 'object' ||
    value === null ||
    !(
      syncPersistenceContributionRegistrationBrand in value
    )
  ) {
    return false;
  }
  const contribution = value as SyncPersistenceContributionRegistration;
  return contribution[syncPersistenceContributionRegistrationBrand] === true &&
    /^[A-Za-z][A-Za-z0-9_-]*$/.test(contribution.name) &&
    typeof contribution.plan === 'function' &&
    typeof contribution.apply === 'function' &&
    (
      contribution.kind === 'APPLY_SYNC_RECONCILIATION_CONTRIBUTION' ||
      contribution.kind === 'APPLY_SYNC_PROCESS_CONTRIBUTION' ||
      contribution.kind === 'APPLY_SYNC_FINALIZATION_CONTRIBUTION'
    );
}

interface FailPollingCommand {
  kind: 'FAIL_POLLING';
  pollingRunId: string;
  message: string;
}

export interface FailReconciliationCommand {
  kind: 'FAIL_RECONCILIATION';
  reconciliationRunId: string;
  message: string;
}

export interface RecordSyncProcessCommand extends RecordSyncProcessInput {
  kind: 'RECORD_SYNC_PROCESS';
}

export interface CompleteSyncProcessCommand extends CompleteSyncProcessInput {
  kind: 'COMPLETE_SYNC_PROCESS';
}

export interface UpsertDesiredProjectionCommand {
  kind: 'UPSERT_DESIRED_PROJECTION';
  entityId: string;
  desired: ReconciliationDesiredProjection;
}

export interface MarkDesiredProjectionsAbsentCommand {
  kind: 'MARK_DESIRED_PROJECTIONS_ABSENT';
  entityId: string;
  sourceSystemId: string;
  targetSystemId: string;
  pollingRunId: string;
  presentExternalIds: readonly string[];
}

export interface FinalizeDesiredAbsenceCommand {
  kind: 'FINALIZE_DESIRED_ABSENCE';
  entityId: string;
  internalId: string;
  sourceSystemId: string;
  sourceExternalId: string;
  targetSystemId: string;
  targetExternalId: string;
}

export interface RecordDesireObservationCommand {
  kind: 'RECORD_DESIRE_OBSERVATION';
  observation: DesireObservation;
}

export interface LinkActionToDesireCommand {
  kind: 'LINK_ACTION_TO_DESIRE';
  identity: DesireActionIdentity;
}

export interface LinkActionToCurrentDesireCommand {
  kind: 'LINK_ACTION_TO_CURRENT_DESIRE';
  transactionId: string;
  actionIndex: number;
  entityId: string;
  internalId: string;
  targetSystemId: string;
}

export interface UpsertReconciliationMappingCommand {
  kind: 'UPSERT_RECONCILIATION_MAPPING';
  entityId: string;
  mapping: ReconciliationMappingUpdate;
}

export interface ReplaceReconciliationMappingCommand {
  kind: 'REPLACE_RECONCILIATION_MAPPING';
  entityId: string;
  log: PersistedSyncLog;
  internalId: string;
}

export interface ArchiveSupersededReconciliationMappingsCommand {
  kind: 'ARCHIVE_SUPERSEDED_RECONCILIATION_MAPPINGS';
  entityId: string;
  logs: readonly PersistedSyncLog[];
  desiredMappings: ReadonlyMap<
    string,
    readonly ReconciliationMappingUpdate[]
  >;
  outcomes: ReadonlyMap<string, ReconciliationState>;
}

export interface MarkSyncLogsStateCommand {
  kind: 'MARK_SYNC_LOGS_STATE';
  logs: readonly PersistedSyncLog[];
  state: ReconciliationState;
}

export interface ReplaceMappingCommand {
  kind: 'REPLACE_MAPPING';
  entityId: string;
  internalId: string;
  systemId: string;
  externalId: string;
}

export interface SyncTriggerAction {
  actionIndex: number;
  targetSystem: string;
  transformedPayload: unknown;
  operation: ActionOperation;
  targetId?: string;
  mappingIntent?: MappingIntent;
  dependencyActionIndexes?: readonly number[];
}

export type SyncPersistenceBootstrapCommand =
  | BeginSyncBootstrapCommand
  | StartSyncBootstrapCommand
  | CompleteSyncBootstrapCommand
  | FailSyncBootstrapCommand
  | ActivateSyncBootstrapCommand
  | RefreshSyncBootstrapCommand
  | ReviewSyncBootstrapPairingCommand
  | ClassifySyncBootstrapTargetOnlyCommand
  | AcceptSyncBootstrapProposalsCommand;

export type SyncPersistenceLifecycleCommand =
  | BeginReconciliationCommand
  | CompleteReconciliationCommand
  | ApplySyncContributionCommand
  | FailReconciliationCommand
  | RecordSyncProcessCommand
  | CompleteSyncProcessCommand
  | UpsertDesiredProjectionCommand
  | MarkDesiredProjectionsAbsentCommand
  | FinalizeDesiredAbsenceCommand
  | RecordDesireObservationCommand
  | LinkActionToDesireCommand
  | LinkActionToCurrentDesireCommand
  | UpsertReconciliationMappingCommand
  | ReplaceReconciliationMappingCommand
  | ArchiveSupersededReconciliationMappingsCommand
  | MarkSyncLogsStateCommand
  | ReplaceMappingCommand;

export type SyncPersistenceCommand =
  | SyncPersistenceBootstrapCommand
  | SyncPersistenceLifecycleCommand;

export type ImmediateSyncPersistenceCommand = Exclude<
  SyncPersistenceCommand,
  RefreshSyncBootstrapCommand
>;
export type ImmediateSyncBootstrapCommand = Exclude<
  SyncPersistenceBootstrapCommand,
  RefreshSyncBootstrapCommand
>;

export type SyncPersistenceCommandErrorCode =
  | 'NOT_FOUND'
  | 'STALE_REVISION'
  | 'INVALID_PHASE'
  | 'LEASE_LOST'
  | 'MISSING_CONTRIBUTION'
  | 'STALE_EVIDENCE'
  | 'OVER_AGE_EVIDENCE'
  | 'UNRESOLVED_REVIEW'
  | 'CONTRIBUTION_FAILED'
  | 'CORRUPT_STATE';

export type SyncPersistenceOperation =
  | 'REGISTER_SYNC_SCHEDULE'
  | 'LOCK_SYNC_SCHEDULE'
  | 'LOAD_SYNC_SCHEDULE'
  | 'CLAIM_SYNC_SCHEDULE'
  | 'INSPECT_SYNC_RUN'
  | 'LOCK_SYNC_RUN'
  | 'RENEW_SYNC_RUN_LEASE'
  | 'RETRY_SYNC_RUN'
  | 'COMPLETE_SYNC_RUN'
  | 'FAIL_SYNC_RUN'
  | 'ADVANCE_SYNC_PROCESS'
  | 'COMPLETE_SYNC_CLAIM';

export class SyncPersistenceOperationError extends Error {
  public override readonly name = 'SyncPersistenceOperationError';

  public constructor(
    public readonly operation: SyncPersistenceOperation,
    options: ErrorOptions,
  ) {
    super(
      `Sync Persistence operation ${operation} failed: ` +
        (options.cause instanceof Error
          ? options.cause.message
          : String(options.cause)),
      options,
    );
  }
}

export class SyncPersistenceCommandError extends Error {
  public override readonly name = 'SyncPersistenceCommandError';

  public constructor(
    public readonly code: SyncPersistenceCommandErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export interface SyncPersistenceBootstrapInspection {
  revision: string;
  bootstrapRunId: string;
  processName: string;
  phase: SyncBootstrapInspectionRun['status'];
  syncRunId: string;
  startedAt: string;
  completedAt: string | undefined;
  errorMessage: string | undefined;
  sourceSystemId: string;
  targetSystemId: string | undefined;
  sourceSnapshotId: string | undefined;
  targetSnapshotId: string | undefined;
  deliveryStatus?: SyncBootstrapDeliveryStatus;
  triggerId?: string;
  actionCount?: number;
  actionCounts?: SyncBootstrapActionCounts;
  reviewCounts: SyncBootstrapInspectionReviewCounts;
  cases: SyncBootstrapInspectionReviewCase[];
  schedule: {
    registered: boolean;
    enabled: boolean | undefined;
    nextDueAt: string | undefined;
    wasEnabledBeforeBootstrap: boolean | undefined;
  };
}

export interface InspectSyncBootstrapInput {
  processName: string;
  bootstrapRunId?: string;
}

export interface RequestManualSyncRunInput {
  processName: string;
  requestedAt?: Date;
}

export type RegisterSyncScheduleInput = SyncScheduleDefinition & {
  now?: Date;
};

export interface LockSyncRunInput {
  syncRunId: string;
  leaseOwner: string;
  leaseExpiresAt: string;
  now?: Date;
}

export interface ClaimSyncScheduleInput {
  processName: string;
  leaseOwner: string;
  now?: Date;
  leaseDurationMs?: number;
}

export type RenewSyncRunLeaseInput = LockSyncRunInput;

export interface RetrySyncRunInput {
  syncRunId: string;
  leaseOwner: string;
  errorMessage: string;
  now?: Date;
}

export interface CompleteSyncRunInput {
  syncRunId: string;
  leaseOwner: string;
  now?: Date;
}

export interface FailSyncRunInput extends CompleteSyncRunInput {
  errorMessage: string;
}

export interface SetSyncProcessPhaseCommand {
  kind: 'SET_SYNC_PROCESS_PHASE';
  syncRunId: string;
  leaseOwner: string;
  leaseFenceAt?: string;
  phase: 'POLLING' | 'RECONCILING' | 'ACTIONS_READY';
  pollingRunId?: string;
  reconciliationRunId?: string;
}

export interface CompleteSyncClaimCommand {
  kind: 'COMPLETE_SYNC_CLAIM';
  syncRunId: string;
  leaseOwner: string;
  leaseFenceAt?: string;
  pollingRunId: string;
  reconciliationRunId: string;
  sourceSystemId: string;
  targetSystemId: string;
  entityId: string;
  result: CompleteReconciliationCommand['result'];
}

export interface SyncRunInspection {
  id: string;
  processName: string;
  scheduledOccurrenceAt: string;
  triggerId: string;
  phase: SyncRunClaim['phase'];
  attempts: number;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  completedAt: string | null;
  errorMessage: string | null;
}

export interface InspectSyncScheduleInput {
  processName: string;
  now?: Date;
}

export interface EnableSyncScheduleInput {
  processName: string;
  now?: Date;
}

export interface DisableSyncScheduleInput {
  processName: string;
}

export const updateSyncScheduleRecurrenceInputSchema = z.object({
  processName: z.string().min(1),
  recurrence: syncRecurrenceSchema,
  timeZone: z.string().min(1),
  expectedRevision: z.string().min(1),
  now: z.date().optional(),
});

export type UpdateSyncScheduleRecurrenceInput = z.infer<
  typeof updateSyncScheduleRecurrenceInputSchema
>;

export interface SyncScheduleInspection {
  processName: string;
  revision: string;
  enabled: boolean;
  recurrence: SyncRecurrence;
  timeZone: string;
  nextDueAt: string;
  due: boolean;
  lastOccurrenceAt?: string;
  activeRunId?: string;
  bootstrapGate: {
    policy: SyncScheduleRegistration['bootstrapPolicy'];
    required: boolean;
  };
}

export interface AcceptedManualSyncRunRequest {
  accepted: true;
  status: 'ACCEPTED';
  processName: string;
  runId: string;
  triggerId: string;
  scheduledOccurrenceAt: string;
}

export interface RejectedManualSyncRunRequest {
  accepted: false;
  status: 'REJECTED';
  processName: string;
  reason:
    | 'SCHEDULE_NOT_REGISTERED'
    | 'SCHEDULE_DISABLED'
    | 'BOOTSTRAP_REQUIRED'
    | 'ACTIVE_RUN'
    | 'OCCURRENCE_EXISTS';
  activeRunId?: string;
  existingRunId?: string;
}

export type ManualSyncRunRequest =
  | AcceptedManualSyncRunRequest
  | RejectedManualSyncRunRequest;

export interface SyncPersistenceOccurrenceResult {
  kind:
    | SyncPersistenceLifecycleCommand['kind']
    | BeginPollingCommand['kind']
    | CompletePollingCommand['kind']
    | FailPollingCommand['kind']
    | 'LOCK_SYNC_RUN'
    | 'RETRY_SYNC_RUN'
    | 'COMPLETE_SYNC_RUN'
    | 'FAIL_SYNC_RUN';
  occurrenceType:
    | 'POLLING_RUN'
    | 'RECONCILIATION_RUN'
    | 'SYNC_RUN'
    | 'SYNC_PROCESS'
    | 'DESIRED_PROJECTION'
    | 'DESIRE_OBSERVATION'
    | 'ACTION_DESIRE'
    | 'RECONCILIATION_MAPPING'
    | 'SYNC_LOG'
    | 'MAPPING'
    | 'ACTION_SET'
    | 'SYNC_CONTRIBUTION';
  occurrenceId: string;
  state: string;
  revision: string;
}

export interface SyncPersistenceContributionCommandResult<
  Invariant extends Readonly<Record<string, unknown>> =
    Readonly<Record<string, unknown>>,
>
  extends SyncPersistenceOccurrenceResult {
  invariant: Invariant;
}

export interface SyncPersistenceDesireObservationResult
  extends SyncPersistenceOccurrenceResult {
  kind: 'RECORD_DESIRE_OBSERVATION';
  desireObservation: DesireObservationResult;
}

export interface SyncPersistencePollingResult
  extends SyncPersistenceOccurrenceResult {
  occurrenceType: 'POLLING_RUN';
  recordCount: number;
}

export interface SyncProcessContributionEvidence {
  transactionId: string;
  processName: string;
  syncRunId: string;
  state: 'COMPLETE' | 'PARTIAL';
  recordCount: number;
  reviewCount: number;
}

export interface ReconciliationContributionEvidence {
  reconciliationRunId: string;
  state: 'SUCCESS' | 'PARTIAL';
  matchedCount: number;
  unmappedCount: number;
  pendingManualReviewCount: number;
  policySatisfied: boolean;
}

export interface SyncPersistenceAbsentProjection {
  internalId: string;
  sourceExternalId: string;
  targetExternalId: string | undefined;
}

export interface SyncPersistenceAbsentProjectionsResult
  extends SyncPersistenceOccurrenceResult {
  kind: 'MARK_DESIRED_PROJECTIONS_ABSENT';
  absences: SyncPersistenceAbsentProjection[];
}

export interface SyncPersistenceFinalizedAbsenceResult
  extends SyncPersistenceOccurrenceResult {
  kind: 'FINALIZE_DESIRED_ABSENCE';
  hasActiveMappings: boolean;
}

export type SyncTriggerDesireEffect =
  | {
      observed: true;
      actionIndex: number;
      identity: Omit<DesireActionIdentity, 'transactionId' | 'actionIndex'>;
    }
  | {
      observed: false;
      actionIndex: number;
      entityId: string;
      internalId: string;
      targetSystemId: string;
    };

export interface CompleteSyncTriggerProcessingInput {
  transactionId: string;
  mappings: readonly Omit<ReplaceMappingCommand, 'kind'>[];
  actions: readonly SyncTriggerAction[];
  desires: readonly SyncTriggerDesireEffect[];
}

export interface SyncBootstrapActivationContributionEffects {
  sourceSystem: string;
  eventType: string;
  sourceId: string;
  payload: unknown;
  actions: readonly SyncBootstrapActivationAction[];
  mappingEffects?: readonly Omit<ReplaceMappingCommand, 'kind'>[];
  desiredProjectionEffects?: readonly Omit<
    UpsertDesiredProjectionCommand,
    'kind'
  >[];
}

export interface SyncBootstrapActivationContribution {
  processName: string;
  contribute(
    plan: SyncBootstrapActivationPlan,
    context: SyncBootstrapActivationContributionContext,
  ):
    | SyncBootstrapActivationContributionEffects
    | Promise<SyncBootstrapActivationContributionEffects>;
}

export interface SyncBootstrapActivationContributionContext {
  bootstrapRunId: string;
  sourcePollingRunId: string;
  targetPollingRunId: string;
}

export interface SyncPersistenceContributions {
  readonly bootstrapActivation?: SyncBootstrapActivationContribution;
  readonly bootstrapRefresh?: SyncBootstrapRefreshProcess;
  readonly contributions?: readonly SyncPersistenceContributionRegistration[];
}

export interface SynchronousSyncPersistenceOperations {
  registerSyncSchedule(
    input: RegisterSyncScheduleInput,
  ): SyncScheduleRegistration;
  loadSyncSchedule(
    processName: string,
  ): SyncScheduleRegistration | undefined;
  claimSyncSchedule(
    input: ClaimSyncScheduleInput,
  ): SyncRunClaim | undefined;
  inspectSyncRun(syncRunId: string): SyncRunInspection | undefined;
  lockSyncRun(input: LockSyncRunInput): SyncRunClaim;
  renewSyncRunLease(input: RenewSyncRunLeaseInput): SyncRunClaim;
  retrySyncRun(input: RetrySyncRunInput): SyncPersistenceOccurrenceResult;
  completeSyncRun(
    input: CompleteSyncRunInput,
  ): SyncPersistenceOccurrenceResult;
  failSyncRun(input: FailSyncRunInput): SyncPersistenceOccurrenceResult;
  advanceSyncProcess(
    input: Omit<SetSyncProcessPhaseCommand, 'kind'>,
  ): SyncPersistenceOccurrenceResult;
  completeSyncClaim(
    input: Omit<CompleteSyncClaimCommand, 'kind'>,
  ): SyncPersistenceOccurrenceResult;
}

export interface AsyncSyncPersistenceOperations {
  registerSyncSchedule(
    input: RegisterSyncScheduleInput,
  ): Promise<SyncScheduleRegistration>;
  loadSyncSchedule(
    processName: string,
  ): Promise<SyncScheduleRegistration | undefined>;
  claimSyncSchedule(
    input: ClaimSyncScheduleInput,
  ): Promise<SyncRunClaim | undefined>;
  inspectSyncRun(syncRunId: string): Promise<SyncRunInspection | undefined>;
  lockSyncRun(input: LockSyncRunInput): Promise<SyncRunClaim>;
  renewSyncRunLease(input: RenewSyncRunLeaseInput): Promise<SyncRunClaim>;
  retrySyncRun(
    input: RetrySyncRunInput,
  ): Promise<SyncPersistenceOccurrenceResult>;
  completeSyncRun(
    input: CompleteSyncRunInput,
  ): Promise<SyncPersistenceOccurrenceResult>;
  failSyncRun(
    input: FailSyncRunInput,
  ): Promise<SyncPersistenceOccurrenceResult>;
  advanceSyncProcess(
    input: Omit<SetSyncProcessPhaseCommand, 'kind'>,
  ): Promise<SyncPersistenceOccurrenceResult>;
  completeSyncClaim(
    input: Omit<CompleteSyncClaimCommand, 'kind'>,
  ): Promise<SyncPersistenceOccurrenceResult>;
}

export interface SyncPersistenceModule {
  registerSyncSchedule(
    input: RegisterSyncScheduleInput,
  ): SyncScheduleRegistration;
  loadSyncSchedule(
    processName: string,
  ): SyncScheduleRegistration | undefined;
  claimSyncSchedule(
    input: ClaimSyncScheduleInput,
  ): SyncRunClaim | undefined;
  inspectSyncRun(syncRunId: string): SyncRunInspection | undefined;
  lockSyncRun(input: LockSyncRunInput): SyncRunClaim;
  renewSyncRunLease(input: RenewSyncRunLeaseInput): SyncRunClaim;
  retrySyncRun(input: RetrySyncRunInput): SyncPersistenceOccurrenceResult;
  completeSyncRun(
    input: CompleteSyncRunInput,
  ): SyncPersistenceOccurrenceResult;
  failSyncRun(input: FailSyncRunInput): SyncPersistenceOccurrenceResult;
  advanceSyncProcess(
    input: Omit<SetSyncProcessPhaseCommand, 'kind'>,
  ): SyncPersistenceOccurrenceResult;
  completeSyncClaim(
    input: Omit<CompleteSyncClaimCommand, 'kind'>,
  ): SyncPersistenceOccurrenceResult;
  inspectSyncSchedule(
    input: InspectSyncScheduleInput,
  ): SyncScheduleInspection;
  enableSyncSchedule(
    input: EnableSyncScheduleInput,
  ): SyncScheduleRegistration;
  disableSyncSchedule(
    input: DisableSyncScheduleInput,
  ): SyncScheduleRegistration;
  updateSyncScheduleRecurrence(
    input: UpdateSyncScheduleRecurrenceInput,
  ): SyncScheduleInspection;
  requestManualSyncRun(
    input: RequestManualSyncRunInput,
  ): ManualSyncRunRequest;
  resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): string | undefined;
  applyReconciliationContribution<
    Input,
    Invariant extends Readonly<Record<string, unknown>>,
  >(
    contribution: string,
    occurrenceId: string,
    input: Input,
  ): Promise<SyncPersistenceContributionCommandResult<Invariant>>;
  applyProcessContribution<
    Input,
    Invariant extends Readonly<Record<string, unknown>>,
  >(
    contribution: string,
    occurrenceId: string,
    input: Input,
  ): Promise<SyncPersistenceContributionCommandResult<Invariant>>;
  applyFinalizationContribution<
    Input,
    Invariant extends Readonly<Record<string, unknown>>,
  >(
    contribution: string,
    occurrenceId: string,
    input: Input,
  ): Promise<SyncPersistenceContributionCommandResult<Invariant>>;
  observeDesire(
    observation: DesireObservation,
  ): SyncPersistenceDesireObservationResult;
  completeTriggerProcessing(
    input: CompleteSyncTriggerProcessingInput,
  ): void;
  acquirePolling(input: AcquirePollingInput): Promise<
    SyncPersistencePollingResult
  >;
  getSyncProcessContributionEvidence(
    transactionId: string,
  ): SyncProcessContributionEvidence;
  getReconciliationContributionEvidence(
    reconciliationRunId: string,
  ): ReconciliationContributionEvidence;
  getLatestBootstrapRun(
    processName: string,
  ): PersistedSyncBootstrapRun | undefined;
  getBootstrapSnapshots(
    bootstrapRunId: string,
  ): PersistedSyncBootstrapSnapshots | undefined;
  isBootstrapRequired(processName: string): boolean;
  getCompletedPollingRun(
    systemId: string,
    entityId: string,
    syncRunId: string,
  ): { pollingRunId: string; recordCount: number } | undefined;
  getLatestCompletePollingRunId(
    systemId: string,
    entityId: string,
  ): string | undefined;
  listLatestSyncLogs(systemId: string, entityId: string): PersistedSyncLog[];
  listSyncLogsForPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): PersistedSyncLog[];
  findReconciliationIdentity(
    entityId: string,
    log: PersistedSyncLog,
    state: ReconciliationState | 'ACTIVE' | 'ARCHIVED',
  ): string | undefined;
  countExclusiveMappingViolations(entityId: string): number;
  hasOtherMappedExternalRecord(
    entityId: string,
    log: PersistedSyncLog,
    internalId: string,
  ): boolean;
  hasActiveSyncMapping(entityId: string, internalId: string): boolean;
  isActionEligibleForDelivery(actionId: string): boolean;
  updateDeliveryStatus(transactionId: string): void;
  getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): {
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined;
  inspectBootstrap(
    input: InspectSyncBootstrapInput,
  ): SyncPersistenceBootstrapInspection;
  beginBootstrap(
    input: Omit<BeginSyncBootstrapCommand, 'kind'>,
  ): SyncPersistenceBootstrapInspection;
  executeBootstrapOperatorCommand(
    command: ResolvedSyncBootstrapOperatorCommand,
  ):
    | SyncBootstrapOperatorPersistenceResult
    | Promise<SyncBootstrapOperatorPersistenceResult>;
  completeBootstrap(
    input: Omit<CompleteSyncBootstrapCommand, 'kind'>,
  ): SyncPersistenceBootstrapInspection;
  failBootstrap(
    input: Omit<FailSyncBootstrapCommand, 'kind'>,
  ): SyncPersistenceBootstrapInspection;
}

type AsyncSyncPersistenceMethod<Method> = Method extends
  (...parameters: infer Parameters) => infer Result
  ? (...parameters: Parameters) => Promise<Awaited<Result>>
  : Method;

export type AsyncSyncPersistenceModule = {
  [Method in keyof SyncPersistenceModule]: AsyncSyncPersistenceMethod<
    SyncPersistenceModule[Method]
  >;
};

/**
 * Focused persistence capability for asynchronous Client Project Sync
 * callbacks.
 */
export interface AsyncSyncPersistenceConnection {
  readonly sync: AsyncSyncPersistenceModule;
}

export type SyncBootstrapOperatorPersistence = {
  inspectBootstrap(
    input: InspectSyncBootstrapInput,
  ):
    | SyncPersistenceBootstrapInspection
    | Promise<SyncPersistenceBootstrapInspection>;
  executeBootstrapOperatorCommand(
    command: ResolvedSyncBootstrapOperatorCommand,
  ):
    | SyncBootstrapOperatorPersistenceResult
    | Promise<SyncBootstrapOperatorPersistenceResult>;
};

export interface SyncPersistenceConnection {
  readonly open: boolean;
  readonly sync: SyncPersistenceModule;
}

export interface SyncPersistenceBootstrapRefreshInspection
  extends SyncPersistenceBootstrapInspection {
  refresh: {
    snapshot: 'source' | 'target';
    counts: SyncBootstrapReport['counts'];
  };
}
