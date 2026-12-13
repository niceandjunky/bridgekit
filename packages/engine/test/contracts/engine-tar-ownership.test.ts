// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  executeEngineSyncBootstrapActivation,
  executeEngineSyncBootstrapActivationCommand,
} from '../../src/persistence/engine-sync-bootstrap-activation-transition.js';
import {
  materializeSyncBootstrapActivationTar,
} from '../../src/persistence/engine-tar.js';

describe('Engine TAR ownership', () => {
  it('materializes a processed activation TAR in Trigger-Action-delivery order',
    async () => {
      const operations: string[] = [];
      const storage = {
        materializeTrigger: vi.fn(async () => {
          operations.push('trigger');
          return { kind: 'APPLIED' as const, affectedRows: 1 };
        }),
        materializeAction: vi.fn(async () => {
          operations.push('action');
          return 'bootstrap-run:0';
        }),
        resetDeliveryError: vi.fn(async () => {
          operations.push('delivery');
          return { kind: 'APPLIED' as const, affectedRows: 1 };
        }),
      };

      await materializeSyncBootstrapActivationTar(storage, {
        transactionId: 'bootstrap-run',
        sourceSystem: 'orders',
        eventType: 'orders-bootstrap-activated',
        sourceId: 'activation-1',
        payload: { bootstrapRunId: 'bootstrap-run' },
        actions: [{
          actionIndex: 0,
          targetSystem: 'fulfillment',
          transformedPayload: { orderId: 'order-1' },
          operation: 'orders.create',
        }],
      });

      expect(operations).toEqual(['trigger', 'action', 'delivery']);
    });

  it('keeps activation success and schedule restoration Engine-owned',
    async () => {
      const operations: string[] = [];
      const result = { owner: 'engine', deliveryStatus: 'PENDING' } as const;

      await expect(executeEngineSyncBootstrapActivation({
        bootstrapRunId: 'bootstrap-run',
        sourcePollingRunId: 'source-poll',
        targetPollingRunId: 'target-poll',
        reviewer: 'operator@example.test',
        reason: 'activate reviewed baseline',
        maximumSnapshotAgeMs: 60_000,
        activatedAt: new Date('2030-01-01T00:00:00.000Z'),
        contribution: {
          processName: 'orders-to-fulfillment',
          contribute: () => {
            operations.push('contribute');
            return {
              sourceSystem: 'orders',
              eventType: 'orders-bootstrap-activated',
              sourceId: 'activation-1',
              payload: { lifecycleResult: 'adapter-value' },
              actions: [],
            };
          },
        },
      }, {
        activationPlan: () => {
          operations.push('plan');
          return {
            sourceSystemId: 'orders',
            targetSystemId: 'fulfillment',
            entityId: 'order',
            records: [],
          };
        },
        applyMapping: () => {
          operations.push('mapping');
        },
        applyDesiredProjection: () => {
          operations.push('desired');
        },
        recordActivation: () => {
          operations.push('tar');
        },
        completeLifecycle: () => {
          operations.push('complete');
        },
        restoreSchedule: () => {
          operations.push('restore');
        },
        result: () => {
          operations.push('result');
          return result;
        },
      })).resolves.toBe(result);

      expect(operations).toEqual([
        'plan',
        'contribute',
        'tar',
        'complete',
        'restore',
        'result',
      ]);
    });

  it('records activation failure after rolling back to the same checkpoint',
    async () => {
      const operations: string[] = [];
      const failure = new Error('materialization failed');

      const outcome = await executeEngineSyncBootstrapActivationCommand({
        checkpoint: async (operation) => {
          operations.push('checkpoint');
          try {
            return { kind: 'COMPLETED', value: await operation() };
          } catch (error) {
            operations.push('rollback');
            return { kind: 'ROLLED_BACK', error };
          }
        },
        activate: async () => {
          operations.push('activate');
          throw failure;
        },
        recordFailure: async (message) => {
          operations.push(`failure:${message}`);
        },
      });

      expect(outcome).toEqual({ kind: 'FAILED', error: failure });
      expect(operations).toEqual([
        'checkpoint',
        'activate',
        'rollback',
        'failure:materialization failed',
      ]);
    });

  it('keeps activation orchestration free of adapter rows and lifecycle APIs',
    () => {
      const remote = readFileSync(join(
        process.cwd(),
        'packages/engine/src/persistence/remote-sync-persistence.ts',
      ), 'utf8');
      const sqlite = readFileSync(join(
        process.cwd(),
        'packages/engine/src/persistence/sqlite-app-persistence.ts',
      ), 'utf8');
      const remoteActivation = activationRegion(
        remote,
        'private async activateBootstrapIn',
        'private async refreshBootstrapIn',
      );
      const remoteActivationCommand = activationRegion(
        remote,
        'public async executeBootstrapOperatorCommand',
        'public async completeBootstrap',
      );
      const sqliteActivation = activationRegion(
        sqlite,
        "if (command.kind === 'ACTIVATE_BOOTSTRAP') {",
        "if (command.kind === 'REFRESH_BOOTSTRAP') {",
      );

      expect(remoteActivation).not.toMatch(
        /remoteSyncStatements|parseJsonObject|\.external_id/u,
      );
      expect(sqliteActivation).not.toMatch(
        /\.prepare\(|JSON\.parse|activateSyncBootstrapReview/u,
      );
      expect(sqlite).not.toContain('getSyncBootstrapActivationPlan');
      expect(sqlite).not.toContain('recordSyncBootstrapActivation');
      expect(sqlite).not.toContain('restoreSyncBootstrapSchedule(');
      expect(sqlite).not.toContain('failSyncBootstrap(');
      expect(remoteActivationCommand).toContain('database.checkpoint');
    });
});

function activationRegion(
  source: string,
  startToken: string,
  endToken: string,
): string {
  const start = source.indexOf(startToken);
  const end = source.indexOf(endToken, start);
  if (start === -1 || end === -1) {
    throw new Error(`Could not isolate activation region at ${startToken}`);
  }
  return source.slice(start, end);
}
