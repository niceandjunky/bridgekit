// SPDX-License-Identifier: Apache-2.0
import type {
  ActivateBootstrapReviewInput,
  ActivatedBootstrapReview,
  ApproveBootstrapMappingInput,
  BootstrapMappingDecisionResult,
  ClassifyBootstrapLearningOnlyInput,
  SyncBootstrapPersistence,
} from '../../../engine/contracts/sync-persistence.js';

export type {
  ActivateBootstrapReviewInput,
  ActivatedBootstrapReview,
  ApproveBootstrapMappingInput,
  BootstrapMappingDecisionResult,
  ClassifyBootstrapLearningOnlyInput,
} from '../../../engine/contracts/sync-persistence.js';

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

export function classifyBootstrapLearningOnly(
  database: SyncBootstrapPersistence,
  input: ClassifyBootstrapLearningOnlyInput,
): void {
  database.classifySyncBootstrapLearningOnly(input);
}

export function activateBootstrapReview(
  database: SyncBootstrapPersistence,
  input: ActivateBootstrapReviewInput,
): ActivatedBootstrapReview {
  return database.activateSyncBootstrapReview(input);
}
