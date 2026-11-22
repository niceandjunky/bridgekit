/**
 * Health Check
 * 
 * Health reporting for observability.
 * Independent of webhook flow; extendible for future health signals.
 */

import Database from 'better-sqlite3';

export interface HealthStatus {
  status: 'healthy' | 'degraded' | 'unhealthy';
  details: {
    sqlite?: boolean;
  };
  timestamp: string;
}

export class HealthCheck {
  constructor(private db: Database.Database) {}

  /**
   * Check the health of critical systems.
   * 
   * @returns HealthStatus with overall status and details
   */
  check(): HealthStatus {
    const details: HealthStatus['details'] = {};

    // Check SQLite connectivity
    try {
      this.db.prepare('SELECT 1').get();
      details.sqlite = true;
    } catch {
      details.sqlite = false;
    }

    // Determine overall status
    const allHealthy = Object.values(details).every(v => v === true);
    const anyUnhealthy = Object.values(details).some(v => v === false);

    return {
      status: allHealthy ? 'healthy' : anyUnhealthy ? 'unhealthy' : 'degraded',
      details,
      timestamp: new Date().toISOString(),
    };
  }
}
