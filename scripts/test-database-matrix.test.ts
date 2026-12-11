// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from 'node:child_process';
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
    ['missing', undefined],
    ['blank', '   '],
  ] as const)(
    'reports %s local Sync contract evidence as unavailable',
    (_connectionState, connection) => {
      const environment = { ...process.env, NO_COLOR: '1' };
      for (const variable of [
        'TEST_POSTGRES_CONNECTION',
        'TEST_MYSQL_CONNECTION',
        'TEST_MARIADB_CONNECTION',
      ] as const) {
        if (connection === undefined) {
          delete environment[variable];
        } else {
          environment[variable] = connection;
        }
      }

      const result = spawnSync('npx', [
        'vitest',
        'run',
        'packages/engine/test/persistence/sync-contract.test.ts',
      ], {
        cwd: repositoryRoot,
        env: environment,
        encoding: 'utf8',
      });
      const output = `${result.stdout}\n${result.stderr}`;

      expect(result.status).toBe(0);
      expect(output).toContain(
        'UNCONFIGURED: live Sync contract requires a server database',
      );
      expect(output).toContain(
        'DATABASE_MATRIX_CONNECTION=<connection> ' +
        'node scripts/test-database-matrix.ts ' +
        '<postgres|mysql|mariadb>',
      );
      expect(output).toContain(
        '.github/workflows/database-contract.yml',
      );
      expect(output).toContain('1 skipped');
      expect(output).not.toContain('1 passed');
    },
  );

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
        'packages/engine/test/persistence/' +
          'tar-persistence-contract.test.ts',
        'packages/engine/test/persistence/' +
          'remaining-persistence-contract.test.ts',
        'packages/engine/test/persistence/' +
          'bootstrap-proposal-acceptance-persistence.test.ts',
        'packages/engine/test/persistence/sync-contract.test.ts',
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

  it('requires the shared database contract workflow', () => {
    expect(workflow).toContain('database-contract:');
    expect(workflow).toContain(
      'uses: ./.github/workflows/database-contract.yml',
    );
  });
});

describe('shared database contract workflow', () => {
  const workflow = readFileSync(
    new URL(
      '.github/workflows/database-contract.yml',
      `${pathToFileUrl(repositoryRoot)}/`,
    ),
    'utf8',
  );

  it('starts isolated service-container jobs for all server dialects', () => {
    expect(workflow).toContain('fail-fast: false');
    expect(workflow.match(/dialect: (?:postgres|mysql|mariadb)/gu))
      .toHaveLength(3);
    expect(workflow).toContain('image: ${{ matrix.image }}');
    expect(workflow).toContain('DATABASE_MATRIX_CONNECTION');
  });

  it('runs the same matrix runner serially', () => {
    expect(workflow).toContain(
      'node scripts/test-database-matrix.ts ' +
      '${{ matrix.dialect }}',
    );
  });

  it('blocks package publication until every dialect succeeds', () => {
    const releaseWorkflow = readFileSync(
      new URL(
        '.github/workflows/package-release.yml',
        `${pathToFileUrl(repositoryRoot)}/`,
      ),
      'utf8',
    );
    expect(releaseWorkflow).toContain('needs: database-contract');
  });
});

function pathToFileUrl(value: string): string {
  return new URL(`file://${value}`).href;
}
