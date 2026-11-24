import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { initializeDatabase, type DatabaseConnection } from '../db/database.js';
import { registerActionStatusRoute } from './status-route.js';
import { runShippingWorker } from '../workers/shipping-worker.js';

describe('PUT /actions/:id/status', () => {
  const testDbPath = path.join(process.cwd(), `.test-data/action-status-route-${process.pid}.db`);
  let fastify: FastifyInstance;
  let routeDb: DatabaseConnection;
  let actionId: string;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(testDbPath), { recursive: true });
    fs.rmSync(testDbPath, { force: true });

    routeDb = initializeDatabase(testDbPath);
    const transactionId = randomUUID();
    actionId = randomUUID();
    routeDb.prepare(`
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, status
      ) VALUES (?, ?, ?, ?, ?, 'processed')
    `).run(transactionId, 'hr', 'override-test', randomUUID(), '{}');
    routeDb.prepare(`
      INSERT INTO actions (
        id, transaction_id, action_index, target_system, status, transformed_payload
      ) VALUES (?, ?, 0, ?, ?, ?)
    `).run(actionId, transactionId, 'hr', 'PROCESSING', '{}');

    fastify = Fastify();
    registerActionStatusRoute(fastify, routeDb, 'override-secret');
  });

  afterEach(async () => {
    await fastify.close();
    routeDb.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(testDbPath, { force: true });
  });

  it('rejects requests without the configured bearer token', async () => {
    const response = await fastify.inject({
      method: 'PUT',
      url: `/actions/${actionId}/status`,
      payload: { status: 'FAILED' },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: 'Unauthorized' });
  });

  it('updates an action status for an authenticated request', async () => {
    const response = await fastify.inject({
      method: 'PUT',
      url: `/actions/${actionId}/status`,
      headers: { authorization: 'Bearer override-secret' },
      payload: { status: 'FAILED' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ id: actionId, status: 'FAILED' });

    const db = initializeDatabase(testDbPath);
    const action = db
      .prepare('SELECT status, updated_at FROM actions WHERE id = ?')
      .get(actionId) as { status: string; updated_at: string };
    db.close();

    expect(action.status).toBe('FAILED');
    expect(action.updated_at).toBeTruthy();
  });

  it('rejects unsupported override statuses', async () => {
    const response = await fastify.inject({
      method: 'PUT',
      url: `/actions/${actionId}/status`,
      headers: { authorization: 'Bearer override-secret' },
      payload: { status: 'PROCESSING' },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: 'Invalid request body' });
  });

  it('makes an action eligible for the next retry after override to failed', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ jsonrpc: '2.0', result: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    ));

    const response = await fastify.inject({
      method: 'PUT',
      url: `/actions/${actionId}/status`,
      headers: { authorization: 'Bearer override-secret' },
      payload: { status: 'FAILED' },
    });
    expect(response.statusCode).toBe(200);

    await runShippingWorker({
      dbPath: testDbPath,
      shippingUrl: 'http://core.test',
      shippingIntervalMs: 1000,
    });

    const db = initializeDatabase(testDbPath);
    const action = db
      .prepare('SELECT status FROM actions WHERE id = ?')
      .get(actionId) as { status: string };
    db.close();

    expect(action.status).toBe('SHIPPED');
  });
});
