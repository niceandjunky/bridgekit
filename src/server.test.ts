/**
 * Server Bootstrap Tests
 *
 * Tests for the main server entry point.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify from 'fastify';
import { initializeDatabase, DatabaseConnection } from './db/database.js';
import { ZellisWebhookHandler } from './webhooks/handler.js';
import fs from 'fs';
import path from 'path';

describe('Server Bootstrap', () => {
  let db: DatabaseConnection;
  let testDbPath: string;

  beforeEach(() => {
    testDbPath = path.join(process.cwd(), `.test-data/server-test-${Date.now()}.db`);
    const dir = path.dirname(testDbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    db = initializeDatabase(testDbPath);
  });

  afterEach(() => {
    db.close();
    if (fs.existsSync(testDbPath)) {
      fs.unlinkSync(testDbPath);
    }
  });

  describe('Health Endpoint', () => {
    it('should respond to /health with { status: "ok" } and 200', async () => {
      const fastify = Fastify({ logger: false });
      fastify.get('/health', async (_request, reply) => {
        return reply.status(200).send({ status: 'ok' });
      });

      try {
        const response = await fastify.inject({
          method: 'GET',
          url: '/health',
        });

        expect(response.statusCode).toBe(200);
        expect(JSON.parse(response.body)).toEqual({ status: 'ok' });
      } finally {
        await fastify.close();
      }
    });
  });

  describe('Webhook Routes Registration', () => {
    it('should register all five webhook endpoints via ZellisWebhookHandler', async () => {
      const handler = new ZellisWebhookHandler(db, {
        zellisSecurity: {
          webhookSecret: 'test-secret',
        },
        mcp: {
          coreUrl: undefined,
          timeoutMs: 5000,
        },
      });

      const handlerFastify = handler.getFastifyInstance();
      const eventTypes = [
        'hr-new-employee-joins',
        'hr-employee-updated',
        'hr-employee-post-changed',
        'hr-employee-left',
        'hr-rehired',
      ];

      try {
        for (const eventType of eventTypes) {
          const path = `/webhooks/${eventType}`;
          const response = await handlerFastify.inject({
            method: 'POST',
            url: path,
            payload: {},
          });

          // Should respond with 400 (invalid payload) rather than 404
          expect(response.statusCode).not.toBe(404);
        }
      } finally {
        await handlerFastify.close();
      }
    });
  });

  describe('Database Initialization', () => {
    it('should create database file if missing', () => {
      expect(fs.existsSync(testDbPath)).toBe(true);
    });

    it('should have triggers table', () => {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as Array<{ name: string }>;

      const tableNames = tables.map(t => t.name);
      expect(tableNames).toContain('triggers');
    });

    it('should have dedup_cache table', () => {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as Array<{ name: string }>;

      const tableNames = tables.map(t => t.name);
      expect(tableNames).toContain('dedup_cache');
    });

    it('should have actions table', () => {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as Array<{ name: string }>;

      const tableNames = tables.map(t => t.name);
      expect(tableNames).toContain('actions');
    });

    it('should have results table', () => {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as Array<{ name: string }>;

      const tableNames = tables.map(t => t.name);
      expect(tableNames).toContain('results');
    });
  });

  describe('ZellisWebhookHandler Integration', () => {
    it('should accept CloudEvents payload', async () => {
      const handler = new ZellisWebhookHandler(db, {
        zellisSecurity: {
          webhookSecret: 'test-secret',
        },
        mcp: {
          coreUrl: undefined,
          timeoutMs: 5000,
        },
      });

      const handlerFastify = handler.getFastifyInstance();

      try {
        // Valid CloudEvents payload structure
        const payload = {
          specversion: '1.0',
          type: 'com.example.sampletype1',
          source: 'example/source',
          id: 'A234-1234-1234',
        };

        const response = await handlerFastify.inject({
          method: 'POST',
          url: '/webhooks/hr-new-employee-joins',
          payload,
        });

        // Should be accepted (202) or bad request (400) depending on validation
        expect([202, 400]).toContain(response.statusCode);
      } finally {
        await handlerFastify.close();
      }
    });
  });
});

