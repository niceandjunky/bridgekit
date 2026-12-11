// SPDX-License-Identifier: Apache-2.0
import type {
  ActivateBootstrapReviewInput,
  ActivatedBootstrapReview,
  ApproveBootstrapMappingInput,
  BootstrapMappingDecisionResult,
  ClassifyBootstrapTargetOnlyInput,
  SyncPersistenceModule,
} from '@niceandjunky/bridgekit-engine';
import {
  createLocalSyncBootstrapOperatorPersistenceGateway,
  requireSyncBootstrapOperatorResult,
  SyncBootstrapOperatorService,
} from '@niceandjunky/bridgekit-engine';

export type {
  ActivateBootstrapReviewInput,
  ActivatedBootstrapReview,
  ApproveBootstrapMappingInput,
  BootstrapMappingDecisionResult,
  ClassifyBootstrapTargetOnlyInput,
} from '@niceandjunky/bridgekit-engine';

const PROCESS_NAME = 'hr-employees-learning';

interface BootstrapCommandDatabase {
  readonly sync: SyncPersistenceModule;
}

export async function approveBootstrapMapping(
  database: BootstrapCommandDatabase,
  input: ApproveBootstrapMappingInput,
  expectedRevision?: string,
): Promise<BootstrapMappingDecisionResult> {
  const { bootstrapRunId, ...intent } = input;
  const result = requireSyncBootstrapOperatorResult(
    await new SyncBootstrapOperatorService(
      createLocalSyncBootstrapOperatorPersistenceGateway(database.sync),
    ).execute({
      kind: 'REVIEW',
      processName: PROCESS_NAME,
      input: { ...intent, decision: 'APPROVE' },
      bootstrapRunId,
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    }),
  );
  if (result.review === undefined) {
    throw new Error('Bootstrap approve returned no mapping decision');
  }
  return result.review;
}

export async function rejectBootstrapPairing(
  database: BootstrapCommandDatabase,
  input: ApproveBootstrapMappingInput,
  expectedRevision?: string,
): Promise<BootstrapMappingDecisionResult> {
  const { bootstrapRunId, ...intent } = input;
  const result = requireSyncBootstrapOperatorResult(
    await new SyncBootstrapOperatorService(
      createLocalSyncBootstrapOperatorPersistenceGateway(database.sync),
    ).execute({
      kind: 'REVIEW',
      processName: PROCESS_NAME,
      input: { ...intent, decision: 'REJECT' },
      bootstrapRunId,
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    }),
  );
  if (result.review === undefined) {
    throw new Error('Bootstrap reject returned no mapping decision');
  }
  return result.review;
}

export async function classifyBootstrapTargetOnly(
  database: BootstrapCommandDatabase,
  input: ClassifyBootstrapTargetOnlyInput,
  expectedRevision?: string,
): Promise<void> {
  const { bootstrapRunId, ...intent } = input;
  requireSyncBootstrapOperatorResult(
    await new SyncBootstrapOperatorService(
      createLocalSyncBootstrapOperatorPersistenceGateway(database.sync),
    ).execute({
      kind: 'REVIEW',
      processName: PROCESS_NAME,
      input: { ...intent, decision: 'CLASSIFY' },
      bootstrapRunId,
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    }),
  );
}

export async function activateBootstrapReview(
  database: BootstrapCommandDatabase,
  input: ActivateBootstrapReviewInput,
  expectedRevision?: string,
): Promise<ActivatedBootstrapReview> {
  const { bootstrapRunId, ...intent } = input;
  const result = requireSyncBootstrapOperatorResult(
    await new SyncBootstrapOperatorService(
      createLocalSyncBootstrapOperatorPersistenceGateway(database.sync),
    ).execute({
      kind: 'ACTIVATE',
      processName: PROCESS_NAME,
      input: intent,
      bootstrapRunId,
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    }),
  );
  return {
    bootstrapRunId: result.bootstrapRunId,
    status: result.status,
    sourcePollingRunId: result.sourcePollingRunId,
    targetPollingRunId: result.targetPollingRunId,
  };
}
