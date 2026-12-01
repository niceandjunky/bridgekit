// SPDX-License-Identifier: Apache-2.0
/**
 * Health Check Tests
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { HealthCheck } from '../../src/webhooks/health-check.js';
import {
  initializeDatabase,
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
    it('returns healthy status when database is available', () => {
      const status = healthCheck.check();

      expect(status.status).toBe('healthy');
      expect(status.details.sqlite).toBe(true);
      expect(status.timestamp).toBeDefined();
    });

    it('includes timestamp in ISO format', () => {
      const status = healthCheck.check();

      expect(status.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    });

    it('returns unhealthy when database is unavailable', () => {
      const closedDb = initializeDatabase(':memory:');
      closedDb.close();

      const badHealthCheck = new HealthCheck(closedDb);
      const status = badHealthCheck.check();

      expect(status.status).toBe('unhealthy');
      expect(status.details.sqlite).toBe(false);
    });

    it('includes database status in details', () => {
      const status = healthCheck.check();

      expect(status.details).toHaveProperty('sqlite');
      expect(typeof status.details.sqlite).toBe('boolean');
    });
  });
});
