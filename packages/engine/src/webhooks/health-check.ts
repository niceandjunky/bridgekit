// SPDX-License-Identifier: Apache-2.0
/**
 * Health Check
 * 
 * Health reporting for observability.
 * Independent of webhook flow; extendible for future health signals.
 */

import {
  type AppPersistence,
  type AsyncAppPersistence,
  type SyncObservability,
} from '../persistence/app-persistence-contract.js';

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
  constructor(private db: AppPersistence | AsyncAppPersistence) {}

  /**
   * Check the health of critical systems.
   * 
   * @returns HealthStatus with overall status and details
   */
  async check(): Promise<HealthStatus> {
    const details: HealthStatus['details'] = {};
    let sync: SyncHealth | undefined;
    const driver = (this.db as { driver?: string }).driver;
    const reportsSqlite = driver !== 'postgres'
      && driver !== 'mysql'
      && driver !== 'mariadb';

    try {
      await this.db.checkHealth();
      details.appDatabase = true;
      if (reportsSqlite) {
        details.sqlite = true;
      }
    } catch {
      details.appDatabase = false;
      if (reportsSqlite) {
        details.sqlite = false;
      }
    }
    if (details.appDatabase === true) {
      try {
        sync = await this.readSyncHealth();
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

  private async readSyncHealth(): Promise<SyncHealth> {
    return this.db.getSyncObservability();
  }
}
