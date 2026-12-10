// SPDX-License-Identifier: Apache-2.0
import { readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createDatabaseMatrixPlan,
  generateDatabaseTlsFixtures,
} from './test-database-matrix.js';

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));

describe('database matrix runner', () => {
  it.each([
    ['postgres', 'TEST_POSTGRES_CONNECTION'],
    ['mysql', 'TEST_MYSQL_CONNECTION'],
    ['mariadb', 'TEST_MARIADB_CONNECTION'],
  ] as const)(
    'plans the serial contract suite for %s',
    (dialect, connectionVariable) => {
      const plan = createDatabaseMatrixPlan(dialect, {
        DATABASE_MATRIX_CONNECTION: 'database://contract',
      });

      expect(plan.environment).toMatchObject({
        MOCK_OUTBOUND: 'true',
        [connectionVariable]: 'database://contract',
      });
      expect(plan.workingDirectory).toBe(repositoryRoot.replace(/\/$/u, ''));
      expect(plan.arguments).toEqual([
        'vitest',
        'run',
        '--maxWorkers=1',
        'packages/engine/test/persistence/app-persistence-contract.test.ts',
        'packages/engine/test/sync-contract.test.ts',
        'packages/baseline/test/database-adapter.test.ts',
      ]);
    },
  );

  it('rejects a matrix run without its selected connection', () => {
    expect(() => createDatabaseMatrixPlan('postgres', {})).toThrow(
      'DATABASE_MATRIX_CONNECTION is required',
    );
  });

  it('generates short-lived TLS fixtures without repository secrets', () => {
    const fixtures = generateDatabaseTlsFixtures();
    try {
      const ca = fixtures.environment.TEST_DATABASE_TLS_CA_FILE;
      const key = fixtures.environment.TEST_DATABASE_TLS_KEY_FILE;
      expect(ca).toBeDefined();
      expect(key).toBeDefined();
      expect(readFileSync(String(ca), 'utf8')).toContain(
        'BEGIN CERTIFICATE',
      );
      expect(readFileSync(String(key), 'utf8')).toContain(
        'PRIVATE KEY',
      );
    } finally {
      rmSync(fixtures.directory, { recursive: true, force: true });
    }
  });
});

describe.each([
  '.github/workflows/package-validation.yml',
  '.github/workflows/package-release.yml',
])('%s database contract gate', (workflowPath) => {
  const workflow = readFileSync(
    new URL(workflowPath, `${pathToFileUrl(repositoryRoot)}/`),
    'utf8',
  );

  it('starts isolated service-container jobs for all server dialects', () => {
    expect(workflow).toContain('database-contract:');
    expect(workflow).toContain('fail-fast: false');
    expect(workflow.match(/dialect: (?:postgres|mysql|mariadb)/gu))
      .toHaveLength(3);
    expect(workflow).toContain('image: ${{ matrix.image }}');
    expect(workflow).toContain('DATABASE_MATRIX_CONNECTION');
  });

  it('runs the same matrix runner serially before the package gate', () => {
    expect(workflow).toContain(
      'node scripts/test-database-matrix.ts ' +
      '${{ matrix.dialect }}',
    );
    expect(workflow).toContain('needs: database-contract');
  });
});

function pathToFileUrl(value: string): string {
  return new URL(`file://${value}`).href;
}
