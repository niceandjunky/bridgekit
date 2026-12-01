// SPDX-License-Identifier: Apache-2.0
/**
 * Health Check
 * 
 * Health reporting for observability.
 * Independent of webhook flow; extendible for future health signals.
 */

import {
  checkAppPersistenceHealth,
  type AppPersistence,
  type SyncObservability,
} from '../persistence/database.js';

export type SyncHealth = SyncObservability;

export interface HealthStatus {
  status: 'healthy' | 'degraded' | 'unhealthy';
  details: {
    appDatabase?: boolean;
    sqlite?: boolean;
    syncObservability?: boolean;
  };
  sync?: SyncHealth;
  timestamp: string;
}

export class HealthCheck {
  constructor(private db: AppPersistence) {}

  /**
   * Check the health of critical systems.
   * 
   * @returns HealthStatus with overall status and details
   */
  check(): HealthStatus {
    const details: HealthStatus['details'] = {};
    let sync: SyncHealth | undefined;
    const driver = (this.db as { driver?: string }).driver;
    const reportsSqlite = driver !== 'postgres'
      && driver !== 'mysql'
      && driver !== 'mariadb';

    try {
      checkAppPersistenceHealth(this.db);
      details.appDatabase = true;
      details.sqlite = reportsSqlite ? true : undefined;
    } catch {
      details.appDatabase = false;
      details.sqlite = reportsSqlite ? false : undefined;
    }
    if (details.appDatabase === true) {
      try {
        sync = this.readSyncHealth();
        details.syncObservability = true;
      } catch {
        details.syncObservability = false;
      }
    }

    // Determine overall status
    const allHealthy = Object.values(details).every(v => v === true);
    const anyUnhealthy = Object.values(details).some(v => v === false);

    return {
      status: allHealthy ? 'healthy' : anyUnhealthy ? 'unhealthy' : 'degraded',
      details,
      ...(sync === undefined ? {} : { sync }),
      timestamp: new Date().toISOString(),
    };
  }

  private readSyncHealth(): SyncHealth {
    return this.db.getSyncObservability();
  }
}
