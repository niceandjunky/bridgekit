// SPDX-License-Identifier: Apache-2.0
/**
 * Health Check Tests
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { HealthCheck } from '../../src/webhooks/health-check.js';
import {
  initializeDatabase,
  type AsyncAppPersistence,
  type DatabaseConnection,
} from '../../src/persistence/database.js';

describe('HealthCheck', () => {
  let healthCheck: HealthCheck;
  let db: DatabaseConnection;

  beforeEach(() => {
    db = initializeDatabase(':memory:');
    healthCheck = new HealthCheck(db);
  });

  afterEach(() => {
    db.close();
  });

  describe('check()', () => {
    it('waits for asynchronous database health before reporting', async () => {
      let releaseHealth: (() => void) | undefined;
      const healthBlocked = new Promise<void>((resolve) => {
        releaseHealth = resolve;
      });
      const persistence = {
        driver: 'sqlite',
        async checkHealth() {
          await healthBlocked;
          return { dialect: 'sqlite', healthy: true };
        },
        async getSyncObservability() {
          return {
            schedules: [],
            activeRuns: [],
            snapshots: { success: 0, incomplete: 0, records: 0 },
            actions: {
              pending: 0,
              processing: 0,
              success: 0,
              failed: 0,
              retryPending: 0,
              ambiguous: 0,
              superseded: 0,
            },
            oldestReviewCase: null,
          };
        },
      } as unknown as AsyncAppPersistence;
      let settled = false;
      const check = new HealthCheck(persistence).check().then((status) => {
        settled = true;
        return status;
      });

      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      releaseHealth?.();
      await expect(check).resolves.toMatchObject({
        status: 'healthy',
        details: {
          appDatabase: true,
          sqlite: true,
        },
      });
    });

    it('returns healthy status when database is available', async () => {
      const status = await healthCheck.check();

      expect(status.status).toBe('healthy');
      expect(status.details.sqlite).toBe(true);
      expect(status.timestamp).toBeDefined();
    });

    it('reports a healthy remote APP database without SQLite details', async () => {
      const persistence = {
        driver: 'postgres',
        async checkHealth() {
          return { dialect: 'postgres', healthy: true };
        },
        async getSyncObservability() {
          return db.getSyncObservability();
        },
      } as unknown as AsyncAppPersistence;

      const status = await new HealthCheck(persistence).check();

      expect(status).toMatchObject({
        status: 'healthy',
        details: {
          appDatabase: true,
          syncObservability: true,
        },
      });
      expect(status.details).not.toHaveProperty('sqlite');
    });

    it('includes timestamp in ISO format', async () => {
      const status = await healthCheck.check();

      expect(status.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    });

    it('returns unhealthy when database is unavailable', async () => {
      const closedDb = initializeDatabase(':memory:');
      closedDb.close();

      const badHealthCheck = new HealthCheck(closedDb);
      const status = await badHealthCheck.check();

      expect(status.status).toBe('unhealthy');
      expect(status.details.sqlite).toBe(false);
    });

    it('includes database status in details', async () => {
      const status = await healthCheck.check();

      expect(status.details).toHaveProperty('sqlite');
      expect(typeof status.details.sqlite).toBe('boolean');
    });
  });
});
