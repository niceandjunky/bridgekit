// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  blankContribution,
  createBlankEngineConfiguration,
} from '../src/index.js';
import { main } from '../src/server.js';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true });
  }
});

describe('Blank Starter runtime', () => {
  it('registers only canonical APP persistence contributions', () => {
    expect(blankContribution.systems).toEqual([]);
    expect(blankContribution.contracts).toEqual([]);
    expect(blankContribution.operations).toEqual([]);
    expect(blankContribution.processes).toEqual([]);
    expect(blankContribution.drivers).toEqual([]);
    expect(blankContribution.syncSchedules ?? []).toEqual([]);
    expect(blankContribution.syncPersistenceContributions).toBeUndefined();
    expect(blankContribution.canonicalEntities.map(({ name }) => name))
      .toEqual(['Organisation', 'Person']);
  });

  it('starts and stops the Engine without outbound Systems', async () => {
    const directory = mkdtempSync(
      path.join(tmpdir(), 'bridgekit-blank-runtime-'),
    );
    temporaryDirectories.push(directory);
    const environment = {
      ...process.env,
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: path.join(directory, 'app.db'),
      MOCK_OUTBOUND: 'true',
      NODE_ENV: 'test',
    };
    const configuration = createBlankEngineConfiguration(environment);
    const runtime = await main({
      configuration,
      environment,
      host: '127.0.0.1',
      port: 0,
      registerSignalHandlers: false,
    });

    try {
      const response = await fetch(`${runtime.baseUrl}/health`);
      expect(response.status).toBe(200);
    } finally {
      await runtime.close();
    }
  }, 15_000);
});
