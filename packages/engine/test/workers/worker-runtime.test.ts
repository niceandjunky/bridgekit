// SPDX-License-Identifier: Apache-2.0
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isWorkerRuntimeCleanupFailure,
  withWorkerRuntime,
} from '../../src/workers/worker-runtime.js';

describe('worker runtime', () => {
  const directories: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const directory of directories.splice(0)) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('provides an empty composed context and closes persistence', async () => {
    const dbPath = createDatabasePath();
    let persistenceClosed = false;

    const result = await withWorkerRuntime(
      { dbPath },
      async ({ persistence, hostContributions, composition }) => {
        const close = persistence.close.bind(persistence);
        vi.spyOn(persistence, 'close').mockImplementation(async () => {
          await close();
          persistenceClosed = persistence.open === false;
        });
        expect(hostContributions).toEqual([]);
        expect(composition.registryConfiguration).toEqual({
          systems: [],
          canonicalEntities: [],
          contracts: [],
          transforms: [],
        });
        expect(composition.hasSyncContributions).toBe(false);
        return 7;
      },
    );

    expect(result).toBe(7);
    expect(persistenceClosed).toBe(true);
  });

  it('composes registry modules before host contributions', async () => {
    const dbPath = createDatabasePath();
    const registryModule = createRegistryModule('extra', 'Extra');
    const hostModule = createRegistryModule('host', 'Host');

    await withWorkerRuntime({
      dbPath,
      registryConfiguration: {
        systems: [{
          name: 'base',
          label: 'Base',
          role: 'source',
          enabled: true,
        }],
        canonicalEntities: [],
        contracts: [],
        transforms: [],
      },
      registryConfigurationModules: [registryModule],
      hostContributionModules: [hostModule],
    }, ({ hostContributions, composition }) => {
      expect(hostContributions).toHaveLength(1);
      expect(composition.registryConfiguration.systems).toEqual([
        {
          name: 'base',
          label: 'Base',
          role: 'source',
          enabled: true,
        },
        {
          name: 'extra',
          label: 'Extra',
          role: 'source',
          enabled: true,
        },
        {
          name: 'host',
          label: 'Host',
          role: 'source',
          enabled: true,
        },
      ]);
    });
  });

  it('retains the operation error as the cause when cleanup also fails',
    async () => {
      const operationError = new Error('operation failed');
      const cleanupError = new Error('cleanup failed');

      const thrown = await captureError(withWorkerRuntime(
        { dbPath: createDatabasePath() },
        async ({ persistence }) => {
          const close = persistence.close.bind(persistence);
          vi.spyOn(persistence, 'close').mockImplementation(async () => {
            await close();
            throw cleanupError;
          });
          throw operationError;
        },
      ));

      expect(thrown).toBeInstanceOf(AggregateError);
      expect(isWorkerRuntimeCleanupFailure(thrown)).toBe(true);
      expect(thrown).toHaveProperty('cause', operationError);
      expect((thrown as AggregateError).errors).toEqual([
        operationError,
        cleanupError,
      ]);
    });

  it('propagates a cleanup failure after a successful operation',
    async () => {
      const cleanupError = new Error('cleanup failed');

      const thrown = await captureError(withWorkerRuntime(
        { dbPath: createDatabasePath() },
        async ({ persistence }) => {
          const close = persistence.close.bind(persistence);
          vi.spyOn(persistence, 'close').mockImplementation(async () => {
            await close();
            throw cleanupError;
          });
          return 'completed';
        },
      ));

      expect(thrown).toBe(cleanupError);
      expect(isWorkerRuntimeCleanupFailure(thrown)).toBe(true);
    });

  function createDatabasePath(): string {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'bridgekit-worker-runtime-'),
    );
    directories.push(directory);
    return path.join(directory, 'app.db');
  }
});

function createRegistryModule(name: string, label: string): string {
  return `data:text/javascript,${
    encodeURIComponent(`
      export default {
        systems: [{
          name: ${JSON.stringify(name)},
          label: ${JSON.stringify(label)},
          role: 'source',
          enabled: true
        }],
        canonicalEntities: [],
        contracts: [],
        transforms: []
      };
    `)
  }`;
}

async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected promise to reject');
}
