// SPDX-License-Identifier: Apache-2.0
/**
 * Internal persistence-local seam for the canonical entity-persistence types.
 * Keep consumers beneath persistence/ on this facade so their dependency is
 * localized; do not bypass it with direct imports from the canonical contract.
 */
export type {
  AsyncEntityPersistenceDatabase,
  AsyncEntityPersistenceSession,
} from '../../contracts/entity-persistence.js';
