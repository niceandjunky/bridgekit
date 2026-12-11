// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type {
  AcceptSyncBootstrapProposalsInput,
  ActivateBootstrapReviewInput,
  ApproveBootstrapMappingInput,
  BootstrapMappingDecisionResult,
  ClassifyBootstrapTargetOnlyInput,
  SyncBootstrapActivationResult,
  SyncBootstrapInspectionReviewCase,
  SyncBootstrapOperatorPersistence,
  SyncBootstrapPairing,
  SyncBootstrapProposalAcceptanceCounts,
  SyncBootstrapProposalAcceptanceResult,
  SyncPersistenceBootstrapInspection,
} from '../contracts/sync-persistence.js';
import {
  SyncBootstrapInspectionError,
  SyncPersistenceCommandError,
} from '../contracts/sync-persistence.js';
import { z } from 'zod';
import { resolveBootstrapPairing } from './bootstrap-pairing.js';

export { SyncBootstrapInspectionError } from '../contracts/sync-persistence.js';

interface SyncBootstrapInspectionOptions {
  bootstrapRunId?: string;
}

interface SyncBootstrapCommandOptions
  extends SyncBootstrapInspectionOptions {
  expectedRevision?: string;
}

interface SyncBootstrapOperatorCommandBase
  extends SyncBootstrapCommandOptions {
  processName: string;
}

export interface SyncBootstrapStatusCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'STATUS';
}

export interface SyncBootstrapCasesCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'CASES';
}

export interface SyncBootstrapStartCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'START';
}

export interface SyncBootstrapRefreshCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'REFRESH';
  snapshot: 'source' | 'target';
}

export interface SyncBootstrapReviewCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'REVIEW';
  input:
    | (Omit<
        ApproveBootstrapMappingInput,
        'bootstrapRunId'
      > & {
        decision: 'APPROVE' | 'REJECT';
      })
    | (Omit<
        ClassifyBootstrapTargetOnlyInput,
        'bootstrapRunId'
      > & {
        decision: 'CLASSIFY';
      });
}

export interface SyncBootstrapLegacyPairingCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'APPROVE_PAIRING' | 'REJECT_PAIRING';
  input: Omit<ApproveBootstrapMappingInput, 'bootstrapRunId'>;
}

export interface SyncBootstrapLegacyClassificationCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'CLASSIFY_TARGET_ONLY';
  input: Omit<ClassifyBootstrapTargetOnlyInput, 'bootstrapRunId'>;
}

export type SyncBootstrapPairingCommand =
  SyncBootstrapLegacyPairingCommand;
export type SyncBootstrapClassificationCommand =
  SyncBootstrapLegacyClassificationCommand;

export interface SyncBootstrapActivationCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'ACTIVATE';
  input: Omit<ActivateBootstrapReviewInput, 'bootstrapRunId'>;
}

export interface SyncBootstrapApproveAllCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'APPROVE_ALL';
  input: Omit<
    AcceptSyncBootstrapProposalsInput,
    'bootstrapRunId' | 'processName' | 'expectedRevision'
  >;
}

export type SyncBootstrapOperatorCommand =
  | SyncBootstrapStatusCommand
  | SyncBootstrapCasesCommand
  | SyncBootstrapStartCommand
  | SyncBootstrapRefreshCommand
  | SyncBootstrapReviewCommand
  | SyncBootstrapActivationCommand
  | SyncBootstrapApproveAllCommand;

export type SyncBootstrapLegacyOperatorCommand =
  | SyncBootstrapLegacyPairingCommand
  | SyncBootstrapLegacyClassificationCommand;

export type SyncBootstrapOperatorCommandInput =
  | SyncBootstrapOperatorCommand
  | SyncBootstrapLegacyOperatorCommand;

const nonBlankString = z.string().trim().min(1).refine(
  (value) => value.trim().length > 0,
  'Expected a non-blank string',
);
const commandSelection = {
  processName: nonBlankString,
  bootstrapRunId: nonBlankString.optional(),
  expectedRevision: nonBlankString.optional(),
};
const reviewInput = {
  expectedSourcePollingRunId: nonBlankString,
  expectedTargetPollingRunId: nonBlankString,
  reviewer: z.string().trim(),
  reason: z.string().trim(),
};
const reviewInputSchema = z.object(reviewInput).superRefine(
  (input, context) => {
    if (input.reviewer.length === 0 || input.reason.length === 0) {
      context.addIssue({
        code: 'custom',
        message: 'Bootstrap review requires a reviewer and reason',
      });
    }
  },
);
const syncBootstrapOperatorCommandSchema =
  z.discriminatedUnion('kind', [
    z.object({
      ...commandSelection,
      kind: z.literal('STATUS'),
    }),
    z.object({
      ...commandSelection,
      kind: z.literal('CASES'),
    }),
    z.object({
      ...commandSelection,
      kind: z.literal('START'),
    }),
    z.object({
      ...commandSelection,
      kind: z.literal('REFRESH'),
      snapshot: z.enum(['source', 'target']),
    }),
    z.object({
      ...commandSelection,
      kind: z.literal('REVIEW'),
      input: z.discriminatedUnion('decision', [
        reviewInputSchema.extend({
          decision: z.enum(['APPROVE', 'REJECT']),
          sourceSystemRecordId: nonBlankString,
          targetSystemRecordId: nonBlankString,
        }),
        reviewInputSchema.extend({
          decision: z.literal('CLASSIFY'),
          targetSystemRecordId: nonBlankString,
          classification: z.literal('UNMANAGED'),
        }),
      ]),
    }),
    z.object({
      ...commandSelection,
      kind: z.enum(['APPROVE_PAIRING', 'REJECT_PAIRING']),
      input: reviewInputSchema.extend({
        sourceSystemRecordId: nonBlankString,
        targetSystemRecordId: nonBlankString,
      }),
    }),
    z.object({
      ...commandSelection,
      kind: z.literal('CLASSIFY_TARGET_ONLY'),
      input: reviewInputSchema.extend({
        targetSystemRecordId: nonBlankString,
        classification: z.literal('UNMANAGED'),
      }),
    }),
    z.object({
      ...commandSelection,
      kind: z.literal('ACTIVATE'),
      input: reviewInputSchema.extend({
        maximumSnapshotAgeMs: z.number().int().nonnegative().safe(),
        now: z.date().optional(),
      }),
    }),
    z.object({
      ...commandSelection,
      kind: z.literal('APPROVE_ALL'),
      input: reviewInputSchema.extend({
        now: z.date().optional(),
      }),
    }),
  ]) satisfies z.ZodType<SyncBootstrapOperatorCommandInput>;

export interface SyncBootstrapStatusSuccess {
  ok: true;
  kind: 'STATUS';
  result: SyncBootstrapStatus;
}

export interface SyncBootstrapCasesSuccess {
  ok: true;
  kind: 'CASES';
  result: SyncBootstrapCases;
}

export interface SyncBootstrapStartSuccess {
  ok: true;
  kind: 'START';
  result: {
    after: SyncBootstrapOperatorEvidence;
  };
}

export interface SyncBootstrapRefreshSuccess {
  ok: true;
  kind: 'REFRESH';
  result: SyncBootstrapRefresh;
}

export interface SyncBootstrapPairingResult {
  review: BootstrapMappingDecisionResult;
  status: SyncBootstrapStatus;
  cases: SyncBootstrapCases;
}

export interface SyncBootstrapReviewResult {
  decision: SyncBootstrapReviewCommand['input']['decision'];
  review?: BootstrapMappingDecisionResult;
  after: SyncBootstrapOperatorEvidence;
}

export interface SyncBootstrapReviewSuccess {
  ok: true;
  kind: 'REVIEW';
  result: SyncBootstrapReviewResult;
}

export interface SyncBootstrapPairingSuccess {
  ok: true;
  kind: 'APPROVE_PAIRING' | 'REJECT_PAIRING';
  result: SyncBootstrapPairingResult;
}

export interface SyncBootstrapClassificationResult {
  status: SyncBootstrapStatus;
  cases: SyncBootstrapCases;
}

export interface SyncBootstrapClassificationSuccess {
  ok: true;
  kind: 'CLASSIFY_TARGET_ONLY';
  result: SyncBootstrapClassificationResult;
}

export interface SyncBootstrapActivationSuccess {
  ok: true;
  kind: 'ACTIVATE';
  result: SyncBootstrapOperatorActivation & {
    after: SyncBootstrapOperatorEvidence;
  };
}

export interface SyncBootstrapProposalAcceptance {
  reviewer: string;
  reason: string;
  acceptedAt: string;
  acceptedProposalGroupCount: number;
  acceptedCounts: SyncBootstrapProposalAcceptanceCounts;
  userDecidedSkipCount: number;
  ambiguousSkipCount: number;
  after: SyncBootstrapOperatorEvidence;
}

export interface SyncBootstrapProposalAcceptanceSuccess {
  ok: true;
  kind: 'APPROVE_ALL';
  result: SyncBootstrapProposalAcceptance;
}

export interface SyncBootstrapCommandFailure {
  ok: false;
  kind:
    | 'MISSING_RUN'
    | 'INVALID_COMMAND'
    | 'STALE_REVISION'
    | 'STALE_EVIDENCE'
    | 'OVER_AGE_EVIDENCE'
    | 'UNRESOLVED_REVIEW'
    | 'INVALID_PHASE'
    | 'LEASE_LOST'
    | 'MISSING_CONTRIBUTION'
    | 'CONTRIBUTION_FAILED'
    | 'CORRUPT_STATE'
    | 'UNKNOWN_FAILURE';
  command: SyncBootstrapOperatorCommandInput['kind'] | 'UNKNOWN';
  message: string;
  error: unknown;
  cleanupError?: unknown;
}

export type SyncBootstrapOperatorOutcome =
  | SyncBootstrapStatusSuccess
  | SyncBootstrapCasesSuccess
  | SyncBootstrapStartSuccess
  | SyncBootstrapRefreshSuccess
  | SyncBootstrapReviewSuccess
  | SyncBootstrapPairingSuccess
  | SyncBootstrapClassificationSuccess
  | SyncBootstrapActivationSuccess
  | SyncBootstrapProposalAcceptanceSuccess
  | SyncBootstrapCommandFailure;

export function requireSyncBootstrapOperatorResult<T>(
  outcome:
    | { ok: true; result: T }
    | SyncBootstrapCommandFailure,
): T {
  if (outcome.ok) return outcome.result;
  if (outcome.error instanceof Error) throw outcome.error;
  throw new Error(outcome.message);
}

export interface SyncBootstrapStatus {
  revision: string;
  bootstrapRunId: string;
  processName: string;
  phase: SyncPersistenceBootstrapInspection['phase'];
  syncRunId: string;
  startedAt: string;
  completedAt: string | undefined;
  errorMessage: string | undefined;
  sourceSystemId: string;
  targetSystemId: string | undefined;
  sourceSnapshotId: string | undefined;
  targetSnapshotId: string | undefined;
  deliveryStatus?: SyncBootstrapActivationResult['deliveryStatus'];
  triggerId?: string;
  actionCount?: number;
  actionCounts?: SyncPersistenceBootstrapInspection['actionCounts'];
  reviewCounts: SyncPersistenceBootstrapInspection['reviewCounts'];
  schedule: SyncPersistenceBootstrapInspection['schedule'];
}

export interface SyncBootstrapCases {
  revision: string;
  bootstrapRunId: string;
  cases: SyncBootstrapOperatorReviewCase[];
}

export interface SyncBootstrapOperatorReviewCase
  extends SyncBootstrapInspectionReviewCase {
  caseGroupId: string;
  pairings: SyncBootstrapPairing[];
}

export interface SyncBootstrapRefresh {
  bootstrapRunId: string;
  snapshot: 'source' | 'target';
  before: Pick<
    SyncBootstrapStatus,
    'phase' | 'sourceSnapshotId' | 'targetSnapshotId'
  >;
  after: SyncBootstrapOperatorEvidence;
  outcomes: {
    total: number;
    autoMatches: number;
    plannedCreates: number;
    unmanaged: number;
    pendingManualReview: number;
  };
}

export interface SyncBootstrapOperatorActivation
  extends SyncBootstrapActivationResult {
  schedule: SyncBootstrapStatus['schedule'];
}

export interface SyncBootstrapOperatorEvidence {
  status: SyncBootstrapStatus;
  cases: SyncBootstrapCases;
}

export type SyncBootstrapOperatorPersistenceRequirement =
  | { access: 'read' }
  | {
      access: 'write';
      contribution?:
        | { kind: 'activation' }
        | { kind: 'refresh'; snapshot: 'source' | 'target' };
    };

export interface SyncBootstrapOperatorPersistenceSession {
  readonly persistence: SyncBootstrapOperatorPersistence;
  close(): void | Promise<void>;
}

export interface SyncBootstrapOperatorPersistenceGateway {
  open(
    requirement: SyncBootstrapOperatorPersistenceRequirement,
  ): Promise<SyncBootstrapOperatorPersistenceSession>;
}

export function createLocalSyncBootstrapOperatorPersistenceGateway(
  persistence: SyncBootstrapOperatorPersistence,
  close: () => void | Promise<void> = () => {},
): SyncBootstrapOperatorPersistenceGateway {
  return {
    open: async () => ({
      persistence,
      close,
    }),
  };
}

export class SyncBootstrapOperatorService {
  public constructor(
    private readonly persistenceGateway:
      SyncBootstrapOperatorPersistenceGateway,
  ) {}

  public execute(
    command: SyncBootstrapRefreshCommand,
  ): Promise<SyncBootstrapRefreshSuccess | SyncBootstrapCommandFailure>;
  public execute(
    command: SyncBootstrapReviewCommand,
  ): Promise<SyncBootstrapReviewSuccess | SyncBootstrapCommandFailure>;
  public execute(
    command: SyncBootstrapStatusCommand,
  ): Promise<SyncBootstrapStatusSuccess | SyncBootstrapCommandFailure>;
  public execute(
    command: SyncBootstrapCasesCommand,
  ): Promise<SyncBootstrapCasesSuccess | SyncBootstrapCommandFailure>;
  public execute(
    command: SyncBootstrapStartCommand,
  ): Promise<SyncBootstrapStartSuccess | SyncBootstrapCommandFailure>;
  public execute(
    command: SyncBootstrapLegacyPairingCommand,
  ): Promise<SyncBootstrapPairingSuccess | SyncBootstrapCommandFailure>;
  public execute(
    command: SyncBootstrapLegacyClassificationCommand,
  ): Promise<SyncBootstrapClassificationSuccess | SyncBootstrapCommandFailure>;
  public execute(
    command: SyncBootstrapActivationCommand,
  ): Promise<SyncBootstrapActivationSuccess | SyncBootstrapCommandFailure>;
  public execute(
    command: SyncBootstrapApproveAllCommand,
  ): Promise<
    SyncBootstrapProposalAcceptanceSuccess | SyncBootstrapCommandFailure
  >;
  public execute(
    command: SyncBootstrapOperatorCommandInput,
  ): Promise<SyncBootstrapOperatorOutcome>;
  public async execute(
    command: SyncBootstrapOperatorCommandInput,
  ): Promise<SyncBootstrapOperatorOutcome> {
    const rawKindCandidate = typeof command === 'object' &&
        command !== null &&
        'kind' in command &&
        typeof command.kind === 'string'
      ? command.kind
      : 'UNKNOWN';
    const rawKind = rawKindCandidate === 'STATUS' ||
        rawKindCandidate === 'CASES' ||
        rawKindCandidate === 'START' ||
        rawKindCandidate === 'REFRESH' ||
        rawKindCandidate === 'REVIEW' ||
        rawKindCandidate === 'APPROVE_PAIRING' ||
        rawKindCandidate === 'REJECT_PAIRING' ||
        rawKindCandidate === 'CLASSIFY_TARGET_ONLY' ||
        rawKindCandidate === 'ACTIVATE' ||
        rawKindCandidate === 'APPROVE_ALL'
      ? rawKindCandidate
      : 'UNKNOWN';
    const parsed = syncBootstrapOperatorCommandSchema.safeParse(command);
    if (!parsed.success) {
      return this.failure(
        rawKind,
        parsed.error,
        'INVALID_COMMAND',
      );
    }
    const requestedCommand = parsed.data;
    const validatedCommand = normalizeSyncBootstrapOperatorCommand(
      requestedCommand,
    );
    let session: SyncBootstrapOperatorPersistenceSession;
    try {
      session = await this.persistenceGateway.open(
        this.persistenceRequirement(validatedCommand),
      );
    } catch (error) {
      return this.failure(requestedCommand.kind, error);
    }

    let outcome: SyncBootstrapOperatorOutcome;
    try {
      outcome = await this.executeCommand(
        session.persistence,
        validatedCommand,
        requestedCommand.kind,
      );
    } catch (error) {
      outcome = this.failure(requestedCommand.kind, error);
    }

    try {
      await session.close();
    } catch (cleanupError) {
      return outcome.ok
        ? this.failure(requestedCommand.kind, cleanupError)
        : {
            ...outcome,
            cleanupError,
          };
    }
    return outcome;
  }

  private persistenceRequirement(
    command: SyncBootstrapOperatorCommand,
  ): SyncBootstrapOperatorPersistenceRequirement {
    switch (command.kind) {
      case 'STATUS':
      case 'CASES':
        return { access: 'read' };
      case 'ACTIVATE':
        return {
          access: 'write',
          contribution: { kind: 'activation' },
        };
      case 'REFRESH':
        return {
          access: 'write',
          contribution: {
            kind: 'refresh',
            snapshot: command.snapshot,
          },
        };
      default:
        return { access: 'write' };
    }
  }

  private async executeCommand(
    persistence: SyncBootstrapOperatorPersistence,
    command: SyncBootstrapOperatorCommand,
    requestedKind: SyncBootstrapOperatorCommandInput['kind'],
  ): Promise<SyncBootstrapOperatorOutcome> {
    try {
      const before = await this.inspect(
        persistence,
        command.processName,
        command,
      );
      switch (command.kind) {
        case 'STATUS':
          return {
            ok: true,
            kind: 'STATUS',
            result: this.toStatus(before),
          };
        case 'CASES':
          return {
            ok: true,
            kind: 'CASES',
            result: this.toCases(before),
          };
        case 'START': {
          const transaction = await this.executeOperatorCommand(before, () =>
            persistence.executeBootstrapOperatorCommand({
              kind: 'START',
              processName: command.processName,
              bootstrapRunId: before.bootstrapRunId,
              expectedRevision:
                command.expectedRevision ?? before.revision,
            }));
          if (transaction.kind !== 'START') {
            throw new Error('Bootstrap START returned mismatched evidence');
          }
          return {
            ok: true,
            kind: 'START',
            result: {
              after: this.toEvidence(transaction.inspection),
            },
          };
        }
        case 'REVIEW': {
          const transaction = await this.executeOperatorCommand(before, () =>
            persistence.executeBootstrapOperatorCommand({
              processName: command.processName,
              bootstrapRunId: before.bootstrapRunId,
              expectedRevision:
                command.expectedRevision ?? before.revision,
              kind: 'REVIEW',
              ...command.input,
            }));
          if (transaction.kind !== 'REVIEW') {
            throw new Error('Bootstrap REVIEW returned mismatched evidence');
          }
          const after = transaction.inspection;
          const result: SyncBootstrapReviewResult = {
            decision: command.input.decision,
            ...(command.input.decision === 'CLASSIFY'
              ? {}
              : {
                  review: pairingDecision(
                    command.input.decision === 'APPROVE'
                      ? 'APPROVE_PAIRING'
                      : 'REJECT_PAIRING',
                    command.input,
                    before,
                    after,
                  ),
                }),
            after: this.toEvidence(after),
          };
          if (requestedKind === 'APPROVE_PAIRING' ||
              requestedKind === 'REJECT_PAIRING') {
            if (result.review === undefined) {
              throw new Error('Bootstrap mapping review returned no decision');
            }
            return {
              ok: true,
              kind: requestedKind,
              result: {
                review: result.review,
                status: result.after.status,
                cases: result.after.cases,
              },
            };
          }
          if (requestedKind === 'CLASSIFY_TARGET_ONLY') {
            return {
              ok: true,
              kind: requestedKind,
              result: {
                status: result.after.status,
                cases: result.after.cases,
              },
            };
          }
          return {
            ok: true,
            kind: 'REVIEW',
            result,
          };
        }
        case 'ACTIVATE': {
          const transaction = await this.executeOperatorCommand(before, () =>
            persistence.executeBootstrapOperatorCommand({
              kind: 'ACTIVATE',
              processName: command.processName,
              bootstrapRunId: before.bootstrapRunId,
              expectedRevision:
                command.expectedRevision ?? before.revision,
              ...command.input,
            }));
          if (transaction.kind !== 'ACTIVATE') {
            throw new Error('Bootstrap ACTIVATE returned mismatched evidence');
          }
          const after = transaction.inspection;
          if (
            after.phase !== 'SUCCESS' ||
            after.triggerId === undefined ||
            after.actionCount === undefined ||
            after.deliveryStatus === undefined ||
            after.sourceSnapshotId === undefined ||
            after.targetSnapshotId === undefined
          ) {
            throw new Error(
              `Bootstrap activation returned incomplete state for ` +
                before.bootstrapRunId,
            );
          }
          return {
            ok: true,
            kind: 'ACTIVATE',
            result: {
              bootstrapRunId: after.bootstrapRunId,
              status: 'SUCCESS',
              sourcePollingRunId: after.sourceSnapshotId,
              targetPollingRunId: after.targetSnapshotId,
              triggerId: after.triggerId,
              actionCount: after.actionCount,
              deliveryStatus: after.deliveryStatus,
              schedule: after.schedule,
              after: this.toEvidence(after),
            },
          };
        }
        case 'APPROVE_ALL': {
          const transaction = await this.executeOperatorCommand(before, () =>
            persistence.executeBootstrapOperatorCommand({
              kind: 'APPROVE_ALL',
              ...this.proposalAcceptanceInput(
                command.processName,
                before,
                command.input,
                command,
              ),
            }));
          if (transaction.kind !== 'APPROVE_ALL') {
            throw new Error('Bootstrap APPROVE_ALL returned mismatched evidence');
          }
          return {
            ok: true,
            kind: 'APPROVE_ALL',
            result: this.toProposalAcceptance(transaction.inspection),
          };
        }
        case 'REFRESH': {
          const transaction = await persistence.executeBootstrapOperatorCommand({
            kind: 'REFRESH',
            processName: command.processName,
            bootstrapRunId: before.bootstrapRunId,
            expectedRevision:
              command.expectedRevision ?? before.revision,
            snapshot: command.snapshot,
          });
          if (transaction.kind !== 'REFRESH') {
            throw new Error('Bootstrap REFRESH returned mismatched evidence');
          }
          const after = transaction.inspection;
          return {
            ok: true,
            kind: 'REFRESH',
            result: {
              bootstrapRunId: after.bootstrapRunId,
              snapshot: command.snapshot,
              before: {
                phase: before.phase,
                sourceSnapshotId: before.sourceSnapshotId,
                targetSnapshotId: before.targetSnapshotId,
              },
              after: this.toEvidence(after),
              outcomes: after.refresh.counts,
            },
          };
        }
      }
    } catch (error) {
      return this.failure(requestedKind, error);
    }
  }

  private async inspect(
    persistence: SyncBootstrapOperatorPersistence,
    processName: string,
    options: SyncBootstrapInspectionOptions,
  ): Promise<SyncPersistenceBootstrapInspection> {
    try {
      return await persistence.inspectBootstrap({
        processName,
        ...(options.bootstrapRunId === undefined
          ? {}
          : { bootstrapRunId: options.bootstrapRunId }),
      });
    } catch (error) {
      if (error instanceof Error) {
        if (
          error.message ===
            `No ${processName} Sync Bootstrap run exists`
        ) {
          throw new SyncBootstrapInspectionError(
            `No ${processName} Bootstrap run exists yet; ` +
              'start the engine so the Sync Bootstrap can record one',
          );
        }
        throw new SyncBootstrapInspectionError(
          error.message
            .replace('Sync Bootstrap review case', 'Review case')
            .replace('Sync Bootstrap run', 'Bootstrap run'),
          { cause: error },
        );
      }
      throw error;
    }
  }

  private proposalAcceptanceInput(
    processName: string,
    inspection: SyncPersistenceBootstrapInspection,
    input: Omit<
      AcceptSyncBootstrapProposalsInput,
      'bootstrapRunId' | 'processName' | 'expectedRevision'
    >,
    options: SyncBootstrapCommandOptions,
  ): AcceptSyncBootstrapProposalsInput {
    return {
      processName,
      bootstrapRunId: inspection.bootstrapRunId,
      expectedRevision: options.expectedRevision ?? inspection.revision,
      ...input,
    };
  }

  private async executeOperatorCommand<
    Result extends SyncPersistenceBootstrapInspection,
  >(
    inspection: SyncPersistenceBootstrapInspection,
    operation: () => Result | Promise<Result>,
  ): Promise<Result> {
    try {
      return await operation();
    } catch (error) {
      if (
        error instanceof SyncPersistenceCommandError &&
        error.code === 'UNRESOLVED_REVIEW'
      ) {
        throw new SyncBootstrapInspectionError(
          `Bootstrap run ${inspection.bootstrapRunId} has unresolved ` +
            'bootstrap review cases',
          { cause: error },
        );
      }

      if (
        error instanceof SyncPersistenceCommandError &&
        (error.code === 'STALE_EVIDENCE' ||
          error.code === 'OVER_AGE_EVIDENCE')
      ) {
        if (error.code === 'OVER_AGE_EVIDENCE') {
          throw new SyncBootstrapInspectionError(error.message, {
            cause: error,
          });
        }
        if (
          !error.message.includes(
            'does not match the submitted Poll Run evidence',
          )
        ) {
          throw new SyncBootstrapInspectionError(
            error.message.replace(
              'is not the latest run',
              'is not the current run',
            ),
            { cause: error },
          );
        }
        throw new SyncBootstrapInspectionError(
          `Bootstrap run ${inspection.bootstrapRunId} snapshot versions ` +
            'do not match current evidence',
          { cause: error },
        );
      }
      throw error;
    }
  }

  private failure(
    command: SyncBootstrapCommandFailure['command'],
    error: unknown,
    kind = this.failureKind(error),
  ): SyncBootstrapCommandFailure {
    return {
      ok: false,
      kind,
      command,
      message: error instanceof Error ? error.message : String(error),
      error,
    };
  }

  private failureKind(
    error: unknown,
  ): SyncBootstrapCommandFailure['kind'] {
    if (
      error instanceof SyncBootstrapInspectionError &&
      /^No .+ Bootstrap run exists yet/.test(error.message)
    ) {
      return 'MISSING_RUN';
    }
    const cause = error instanceof Error ? error.cause : undefined;
    if (
      error instanceof SyncPersistenceCommandError ||
      cause instanceof SyncPersistenceCommandError
    ) {
      const persistenceError: SyncPersistenceCommandError =
        error instanceof SyncPersistenceCommandError
          ? error
          : cause as SyncPersistenceCommandError;
      if (persistenceError.code === 'STALE_REVISION') {
        return 'STALE_REVISION';
      }
      if (persistenceError.code === 'UNRESOLVED_REVIEW') {
        return 'UNRESOLVED_REVIEW';
      }
      if (persistenceError.code === 'INVALID_PHASE') {
        return 'INVALID_PHASE';
      }
      if (persistenceError.code === 'STALE_EVIDENCE') {
        return 'STALE_EVIDENCE';
      }
      if (persistenceError.code === 'OVER_AGE_EVIDENCE') {
        return 'OVER_AGE_EVIDENCE';
      }
      if (persistenceError.code === 'LEASE_LOST' ||
          persistenceError.code === 'MISSING_CONTRIBUTION' ||
          persistenceError.code === 'CONTRIBUTION_FAILED' ||
          persistenceError.code === 'CORRUPT_STATE') {
        return persistenceError.code;
      }
    }
    return 'UNKNOWN_FAILURE';
  }

  private toStatus(
    inspection: SyncPersistenceBootstrapInspection,
  ): SyncBootstrapStatus {
    return {
      revision: inspection.revision,
      bootstrapRunId: inspection.bootstrapRunId,
      processName: inspection.processName,
      phase: inspection.phase,
      syncRunId: inspection.syncRunId,
      startedAt: inspection.startedAt,
      completedAt: inspection.completedAt,
      errorMessage: inspection.errorMessage,
      sourceSystemId: inspection.sourceSystemId,
      targetSystemId: inspection.targetSystemId,
      sourceSnapshotId: inspection.sourceSnapshotId,
      targetSnapshotId: inspection.targetSnapshotId,
      ...(inspection.deliveryStatus === undefined
        ? {}
        : { deliveryStatus: inspection.deliveryStatus }),
      ...(inspection.triggerId === undefined
        ? {}
        : { triggerId: inspection.triggerId }),
      ...(inspection.actionCount === undefined
        ? {}
        : { actionCount: inspection.actionCount }),
      ...(inspection.actionCounts === undefined
        ? {}
        : { actionCounts: inspection.actionCounts }),
      reviewCounts: inspection.reviewCounts,
      schedule: inspection.schedule,
    };
  }

  private toProposalAcceptance(
    result: SyncBootstrapProposalAcceptanceResult,
  ): SyncBootstrapProposalAcceptance {
    return {
      reviewer: result.reviewer,
      reason: result.reason,
      acceptedAt: result.acceptedAt,
      acceptedProposalGroupCount: result.acceptedProposalGroupCount,
      acceptedCounts: result.acceptedCounts,
      userDecidedSkipCount: result.userDecidedSkipCount,
      ambiguousSkipCount: result.ambiguousSkipCount,
      after: this.toEvidence(result),
    };
  }

  private toEvidence(
    inspection: SyncPersistenceBootstrapInspection,
  ): SyncBootstrapOperatorEvidence {
    return {
      status: this.toStatus(inspection),
      cases: this.toCases(inspection),
    };
  }

  private toCases(
    inspection: SyncPersistenceBootstrapInspection,
  ): SyncBootstrapCases {
    const cases = this.groupCases(inspection);
    return {
      revision: inspection.revision,
      bootstrapRunId: inspection.bootstrapRunId,
      cases,
    };
  }

  private groupCases(
    inspection: SyncPersistenceBootstrapInspection,
  ): SyncBootstrapOperatorReviewCase[] {
    const relationshipKeys = new Map<string, Set<string>>();
    const casesByRelationship = new Map<string, Set<string>>();
    for (const reviewCase of inspection.cases) {
      const keys = new Set(
        reviewCase.candidateRecordIds.map((candidateRecordId) =>
          this.pairingKey(
            reviewCase,
            candidateRecordId,
            inspection,
          )
        ),
      );
      if (keys.size === 0) {
        keys.add(
          `record:${reviewCase.systemId}:${reviewCase.externalId}`,
        );
      }
      relationshipKeys.set(reviewCase.caseId, keys);
      for (const key of keys) {
        const related = casesByRelationship.get(key) ?? new Set<string>();
        related.add(reviewCase.caseId);
        casesByRelationship.set(key, related);
      }
    }

    const parents = new Map(
      inspection.cases.map(({ caseId }) => [caseId, caseId]),
    );
    const find = (caseId: string): string => {
      const parent = parents.get(caseId) ?? caseId;
      if (parent === caseId) return caseId;
      const root = find(parent);
      parents.set(caseId, root);
      return root;
    };
    const union = (left: string, right: string) => {
      const leftRoot = find(left);
      const rightRoot = find(right);
      if (leftRoot !== rightRoot) parents.set(rightRoot, leftRoot);
    };
    for (const caseIds of casesByRelationship.values()) {
      const [first, ...rest] = caseIds;
      if (first === undefined) continue;
      for (const caseId of rest) union(first, caseId);
    }

    const componentKeys = new Map<string, Set<string>>();
    for (const reviewCase of inspection.cases) {
      const root = find(reviewCase.caseId);
      const keys = componentKeys.get(root) ?? new Set<string>();
      for (const key of relationshipKeys.get(reviewCase.caseId) ?? []) {
        keys.add(key);
      }
      componentKeys.set(root, keys);
    }
    return inspection.cases.map((reviewCase) => {
      const root = find(reviewCase.caseId);
      const key = JSON.stringify({
        bootstrapRunId: inspection.bootstrapRunId,
        relationships: [...(componentKeys.get(root) ?? [])].sort(),
      });
      return {
        ...reviewCase,
        caseGroupId:
          `case-group-${createHash('sha256').update(key).digest('hex')
            .slice(0, 16)}`,
        pairings: reviewCase.candidateRecordIds.map((candidateRecordId) =>
          resolveBootstrapPairing({
            reviewCaseSystemId: reviewCase.systemId,
            reviewCaseSystemRecordId: reviewCase.externalId,
            candidateSystemRecordId: candidateRecordId,
            sourceSystemId: inspection.sourceSystemId,
          })
        ),
      };
    });
  }

  private pairingKey(
    reviewCase: SyncBootstrapInspectionReviewCase,
    candidateRecordId: string,
    inspection: SyncPersistenceBootstrapInspection,
  ): string {
    const { sourceSystemRecordId, targetSystemRecordId } =
      resolveBootstrapPairing({
        reviewCaseSystemId: reviewCase.systemId,
        reviewCaseSystemRecordId: reviewCase.externalId,
        candidateSystemRecordId: candidateRecordId,
        sourceSystemId: inspection.sourceSystemId,
      });
    return `pairing:${JSON.stringify([
      sourceSystemRecordId,
      targetSystemRecordId,
    ])}`;
  }
}

function normalizeSyncBootstrapOperatorCommand(
  command: SyncBootstrapOperatorCommandInput,
): SyncBootstrapOperatorCommand {
  if (command.kind === 'APPROVE_PAIRING' ||
      command.kind === 'REJECT_PAIRING') {
    return {
      ...command,
      kind: 'REVIEW',
      input: {
        ...command.input,
        decision: command.kind === 'APPROVE_PAIRING'
          ? 'APPROVE'
          : 'REJECT',
      },
    };
  }
  if (command.kind === 'CLASSIFY_TARGET_ONLY') {
    return {
      ...command,
      kind: 'REVIEW',
      input: {
        ...command.input,
        decision: 'CLASSIFY',
      },
    };
  }
  return command;
}

function pairingDecision(
  kind: 'APPROVE_PAIRING' | 'REJECT_PAIRING',
  input: Omit<ApproveBootstrapMappingInput, 'bootstrapRunId'>,
  before: SyncPersistenceBootstrapInspection,
  after: SyncPersistenceBootstrapInspection,
): BootstrapMappingDecisionResult {
  const casesById = new Map(
    after.cases.map((reviewCase) => [reviewCase.caseId, reviewCase]),
  );
  const resolvedCaseCount = before.cases.filter((reviewCase) =>
    reviewCase.state === 'OPEN' &&
    casesById.get(reviewCase.caseId)?.state === 'RESOLVED',
  ).length;
  return {
    sourceSystemRecordId: input.sourceSystemRecordId,
    targetSystemRecordId: input.targetSystemRecordId,
    resolvedCaseCount,
    remainingPairings: after.cases
      .filter((reviewCase) =>
        reviewCase.state === 'OPEN' &&
        reviewCase.systemId === after.sourceSystemId,
      )
      .flatMap((reviewCase) =>
        reviewCase.candidateRecordIds
          .filter((targetSystemRecordId) =>
            kind !== 'REJECT_PAIRING' ||
            reviewCase.externalId !== input.sourceSystemRecordId ||
            targetSystemRecordId !== input.targetSystemRecordId,
          )
          .map((targetSystemRecordId) => ({
            sourceSystemRecordId: reviewCase.externalId,
            targetSystemRecordId,
          })),
      ),
  };
}
