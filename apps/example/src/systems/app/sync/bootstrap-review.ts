// SPDX-License-Identifier: Apache-2.0
import type {
  ActivateBootstrapReviewInput,
  ActivatedBootstrapReview,
  ApproveBootstrapMappingInput,
  BootstrapMappingDecisionResult,
  ClassifyBootstrapTargetOnlyInput,
  SyncBootstrapPersistence,
} from '@niceandjunky/bridgekit-engine';

export type {
  ActivateBootstrapReviewInput,
  ActivatedBootstrapReview,
  ApproveBootstrapMappingInput,
  BootstrapMappingDecisionResult,
  ClassifyBootstrapTargetOnlyInput,
} from '@niceandjunky/bridgekit-engine';

export function approveBootstrapMapping(
  database: SyncBootstrapPersistence,
  input: ApproveBootstrapMappingInput,
): BootstrapMappingDecisionResult {
  return database.resolveSyncBootstrapPairing(input, 'APPROVE_MAPPING');
}

export function rejectBootstrapPairing(
  database: SyncBootstrapPersistence,
  input: ApproveBootstrapMappingInput,
): BootstrapMappingDecisionResult {
  return database.resolveSyncBootstrapPairing(input, 'REJECT_PAIRING');
}

export function classifyBootstrapTargetOnly(
  database: SyncBootstrapPersistence,
  input: ClassifyBootstrapTargetOnlyInput,
): void {
  database.classifySyncBootstrapTargetOnly(input);
}

export function activateBootstrapReview(
  database: SyncBootstrapPersistence,
  input: ActivateBootstrapReviewInput,
): ActivatedBootstrapReview {
  return database.activateSyncBootstrapReview(input);
}
