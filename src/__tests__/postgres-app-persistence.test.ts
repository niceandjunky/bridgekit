// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { expect, it } from 'vitest';
import {
  createDatabaseAdapter,
} from '@niceandjunky/bridgekit-baseline';
import {
  createAsyncEntityPersistenceContribution,
} from '@niceandjunky/bridgekit-engine';
import {
  openAsyncAppPersistence,
} from '../../packages/engine/src/persistence/database.js';

it('runs the authoritative APP contract on fresh PostgreSQL 16', async () => {
  const port = await unusedPort();
  const databaseDir = path.join(
    process.cwd(),
    '.test-data',
    `postgres-app-contract-${process.pid}-${port}`,
  );
  const server = new EmbeddedPostgres({
    databaseDir,
    port,
    user: 'postgres',
    password: 'postgres-test',
    persistent: false,
    autoRehydrateSymlinks: true,
    onLog: () => undefined,
    onError: () => undefined,
  });
  const connection = {
    type: 'postgres' as const,
    connectionString:
      `postgres://postgres:postgres-test@127.0.0.1:${port}/postgres`,
    tls: {
      enabled: false,
      rejectUnauthorized: true,
    },
    pool: {
      maxConnections: 5,
      acquisitionTimeoutMs: 5000,
      idleTimeoutMs: 1000,
    },
  };
  const entityPersistence = createAsyncEntityPersistenceContribution({
    migrations: [{
      name: 'postgres-client-records',
      version: 1,
      apply: (database) => database.execute(`
        CREATE TABLE client_records (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          projection JSON NOT NULL
        )
      `),
      validate: async (database) => {
        const columns = await database.execute<{ name: string }>(
          'PRAGMA table_info(client_records)',
        );
        expect(columns.rows.map(({ name }) => name)).toEqual([
          'id',
          'projection',
        ]);
      },
    }],
  });
  let started = false;

  try {
    await server.initialise();
    await server.start();
    started = true;
    const [first, second] = await Promise.all([
      openAsyncAppPersistence({
        driver: 'postgres',
        connection: connection.connectionString,
        databaseConfiguration: connection,
        entityPersistence,
        sessionFactory: createDatabaseAdapter,
      }),
      openAsyncAppPersistence({
        driver: 'postgres',
        connection: connection.connectionString,
        databaseConfiguration: connection,
        entityPersistence,
        sessionFactory: createDatabaseAdapter,
      }),
    ]);
    try {
      const actionId = await first.transaction(async (transaction) => {
        await transaction.tar.logTrigger(
          'postgres-trigger',
          'fixture-source',
          'created',
          'postgres-source-1',
          { live: true },
        );
        const deliveredAction = await transaction.tar.logAction(
          'postgres-trigger',
          0,
          'fixture-destination',
          { live: true },
          'fixture.create',
        );
        await transaction.tar.logAction(
          'postgres-trigger',
          1,
          'fixture-destination',
          { live: false },
          'fixture.update',
        );
        const deliveredOutcome = {
          actionId: deliveredAction,
          transactionId: 'postgres-trigger',
          actionIndex: 0,
          attemptNumber: 1,
          phase: 'DELIVERY',
          status: 'SUCCESS',
          httpStatus: 201,
          responsePayload: { id: 'external-1' },
          nextActionStatus: 'SUCCESS',
          deliveryCompleted: {
            at: '2026-12-10T08:00:00.000Z',
            httpStatus: 201,
            responsePayload: { id: 'external-1' },
            externalId: 'external-1',
          },
        } as const;
        await transaction.tar.recordDeliveryAttempt(deliveredOutcome);
        await transaction.tar.logResult(
          deliveredOutcome.transactionId,
          deliveredOutcome.actionIndex,
          deliveredOutcome.httpStatus,
          deliveredOutcome.responsePayload,
          deliveredOutcome.status,
        );
        await transaction.tar.updateActionFromOutcome(deliveredOutcome);
        return deliveredAction;
      });
      const version = await first.execute<{ server_version: string }>(
        'SHOW server_version',
      );
      expect(version.rows[0]?.server_version).toMatch(/^16\./u);
      expect((await first.execute(
        'SELECT action_index, status, delivery_attempts FROM actions ' +
          "WHERE transaction_id = 'postgres-trigger' ORDER BY action_index",
      )).rows).toEqual([
        {
          action_index: 0,
          status: 'SUCCESS',
          delivery_attempts: 0,
        },
        {
          action_index: 1,
          status: 'PENDING',
          delivery_attempts: 0,
        },
      ]);
      expect(await first.tar.loadResult('postgres-trigger', 0)).toEqual({
        status: 'SUCCESS',
        http_status: 201,
        response_payload: '{"id":"external-1"}',
      });
      expect((await first.execute(
        'SELECT id FROM action_delivery_attempts WHERE action_id = ?',
        [actionId],
      )).rows).toHaveLength(1);
      await first.tar.logTrigger(
        'postgres-default-claim-trigger',
        'fixture-source',
        'created',
        'postgres-default-claim-source',
        { live: true },
      );
      const defaultClaimActionId = await first.tar.logAction(
        'postgres-default-claim-trigger',
        0,
        'fixture-destination',
        { live: true },
        'fixture.create',
      );
      const triggerClaims = await Promise.all([
        first.tar.claimTrigger('postgres-default-claim-trigger'),
        first.tar.claimTrigger('postgres-default-claim-trigger'),
      ]);
      const actionClaims = await Promise.all([
        first.tar.claimAction(defaultClaimActionId),
        first.tar.claimAction(defaultClaimActionId),
      ]);
      expect(triggerClaims.filter(Boolean)).toHaveLength(1);
      expect(actionClaims.filter(Boolean)).toHaveLength(1);
      const history = await second.execute<{
        name: string;
        version: number;
      }>(
        'SELECT name, version FROM _entity_schema_version',
      );
      expect(history.rows).toEqual([{
        name: 'postgres-client-records',
        version: 1,
      }]);

      await expect(first.transaction(async (transaction) => {
        await transaction.tar.logTrigger(
          'rolled-back-trigger',
          'fixture-source',
          'created',
          'rolled-back-source',
          { rolledBack: true },
        );
        const rolledBackAction = await transaction.tar.logAction(
          'rolled-back-trigger',
          0,
          'fixture-destination',
          { rolledBack: true },
          'fixture.create',
        );
        await transaction.tar.logAction(
          'rolled-back-trigger',
          1,
          'fixture-destination',
          { rolledBack: true },
          'fixture.update',
        );
        const rolledBackOutcome = {
          actionId: rolledBackAction,
          transactionId: 'rolled-back-trigger',
          actionIndex: 0,
          attemptNumber: 1,
          phase: 'DELIVERY',
          status: 'SUCCESS',
          httpStatus: 200,
          responsePayload: { rolledBack: true },
          nextActionStatus: 'SUCCESS',
        } as const;
        await transaction.tar.recordDeliveryAttempt(rolledBackOutcome);
        await transaction.tar.logResult(
          rolledBackOutcome.transactionId,
          rolledBackOutcome.actionIndex,
          rolledBackOutcome.httpStatus,
          rolledBackOutcome.responsePayload,
          rolledBackOutcome.status,
        );
        await transaction.tar.updateActionFromOutcome(rolledBackOutcome);
        throw new Error('rollback fixture');
      })).rejects.toThrow('rollback fixture');
      expect((await first.execute(
        'SELECT COUNT(*)::integer AS count FROM triggers ' +
          "WHERE id = 'rolled-back-trigger'",
      )).rows[0]).toEqual({ count: 0 });
      expect((await first.execute(
        'SELECT COUNT(*)::integer AS count FROM actions ' +
          "WHERE transaction_id = 'rolled-back-trigger'",
      )).rows[0]).toEqual({ count: 0 });
      expect((await first.execute(
        'SELECT COUNT(*)::integer AS count FROM results ' +
          "WHERE transaction_id = 'rolled-back-trigger'",
      )).rows[0]).toEqual({ count: 0 });
      expect((await first.execute(
        'SELECT COUNT(*)::integer AS count FROM action_delivery_attempts',
      )).rows[0]).toEqual({ count: 1 });
    } finally {
      await first.close();
      await second.close();
    }
  } finally {
    if (started) {
      await server.stop();
    } else {
      fs.rmSync(databaseDir, { recursive: true, force: true });
    }
  }
}, 60_000);

function unusedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close();
        reject(new Error('Unable to reserve a PostgreSQL test port'));
        return;
      }
      server.close((error) => {
        if (error) reject(error);
        else resolve(address.port);
      });
    });
  });
}
