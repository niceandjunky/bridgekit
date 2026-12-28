// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const packageRoot = fileURLToPath(new URL('../..', import.meta.url));
const repositoryRoot = path.resolve(packageRoot, '../..');
const temporaryRoots: string[] = [];

afterEach(() => {
  for (const temporaryRoot of temporaryRoots.splice(0)) {
    rmSync(temporaryRoot, { force: true, recursive: true });
  }
});

describe('Engine polling contracts', () => {
  it('exposes a generic page and driver from the package root', () => {
    const build = spawnSync('npm', [
      'run',
      'build',
      '--workspace',
      '@niceandjunky/bridgekit-engine',
    ], {
      cwd: repositoryRoot,
      encoding: 'utf8',
    });
    expect(build.status, `${build.stdout}\n${build.stderr}`).toBe(0);

    const temporaryRoot = mkdtempSync(
      path.join(packageRoot, '.polling-contract-'),
    );
    temporaryRoots.push(temporaryRoot);
    const consumerPath = path.join(temporaryRoot, 'consumer.ts');

    writeFileSync(consumerPath, `
      import type {
        NormalizedPollingDiagnostic,
        PollingCheckpoint,
        PollingDriver,
        PollingPage,
        PollingRecord,
      } from '@niceandjunky/bridgekit-engine';

      interface RawRecord {
        readonly transportId: number;
        readonly payload: Record<string, unknown>;
      }

      const normalizedRecord: PollingRecord = {
        id: 'record-1',
        externalId: 'external-1',
        identifier: null,
        mappingExternalIdAliases: [],
        identityProjection: {},
        transferProjection: {},
        sourceRepresentation: {},
        observationMetadata: {},
      };
      const normalizedPage: PollingPage = {
        records: [normalizedRecord],
      };
      const rawPage: PollingPage<RawRecord> = {
        records: [{
          transportId: 1,
          payload: {},
        }],
      };
      const checkpoint: PollingCheckpoint = {
        afterTransportId: 1,
      };
      const diagnostic: NormalizedPollingDiagnostic = {
        classification: 'retryable',
        retryHintMs: 1_000,
        nextAttemptAt: '2026-01-01T00:00:01.000Z',
      };
      const synchronousDriver: PollingDriver<RawRecord> = {
        pollPage: () => rawPage,
      };
      const asynchronousDriver: PollingDriver<RawRecord> = {
        pollPage: async (value) => {
          const opaqueCheckpoint: PollingCheckpoint = value;
          void opaqueCheckpoint;
          return {
            records: [],
            nextCheckpoint: checkpoint,
            diagnostics: diagnostic,
          };
        },
      };

      void normalizedPage;
      void synchronousDriver.pollPage(checkpoint);
      void asynchronousDriver.pollPage();
    `);

    const result = spawnSync(process.execPath, [
      path.join(packageRoot, '../../node_modules/typescript/bin/tsc'),
      '--ignoreConfig',
      '--noEmit',
      '--strict',
      '--skipLibCheck',
      '--target',
      'ES2024',
      '--module',
      'NodeNext',
      '--moduleResolution',
      'NodeNext',
      consumerPath,
    ], {
      cwd: packageRoot,
      encoding: 'utf8',
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  });
});
