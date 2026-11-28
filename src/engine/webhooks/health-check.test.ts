// SPDX-License-Identifier: Apache-2.0
/**
 * Health Check Tests
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { HealthCheck } from './health-check.js';

describe('HealthCheck', () => {
  let healthCheck: HealthCheck;
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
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
      const closedDb = new Database(':memory:');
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
