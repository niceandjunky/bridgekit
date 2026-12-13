// SPDX-License-Identifier: Apache-2.0
import type {
  SyncPersistenceModule,
} from '../contracts/sync-persistence.js';

export interface DatabaseConnectionPort {
  readonly driver: 'sqlite';
  readonly sync: SyncPersistenceModule;
  close(): void;
}
