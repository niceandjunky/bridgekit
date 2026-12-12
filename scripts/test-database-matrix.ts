// SPDX-License-Identifier: Apache-2.0
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const serverDialects = ['postgres', 'mysql', 'mariadb'] as const;
export type DatabaseMatrixDialect = typeof serverDialects[number];

const connectionVariables = {
  postgres: 'TEST_POSTGRES_CONNECTION',
  mysql: 'TEST_MYSQL_CONNECTION',
  mariadb: 'TEST_MARIADB_CONNECTION',
} as const;

export interface DatabaseMatrixPlan {
  readonly dialect: DatabaseMatrixDialect;
  readonly workingDirectory: string;
  readonly arguments: readonly string[];
  readonly environment: NodeJS.ProcessEnv;
}

export const databaseMatrixContractTests = [
  'packages/engine/test/persistence/app-persistence-contract.test.ts',
  'packages/engine/test/persistence/identity-persistence-contract.test.ts',
  'packages/engine/test/persistence/tar-persistence-contract.test.ts',
  'packages/engine/test/persistence/retention-persistence-contract.test.ts',
  'packages/engine/test/persistence/remaining-persistence-contract.test.ts',
  'packages/engine/test/persistence/' +
    'bootstrap-proposal-acceptance-persistence.test.ts',
  'packages/engine/test/persistence/sync-contract.test.ts',
  'packages/baseline/test/database-adapter.test.ts',
] as const;

export function createDatabaseMatrixPlan(
  candidate: string,
  environment: NodeJS.ProcessEnv,
): DatabaseMatrixPlan {
  if (!serverDialects.some((dialect) => dialect === candidate)) {
    throw new Error(
      'Database matrix dialect must be postgres, mysql, or mariadb',
    );
  }
  const dialect = candidate as DatabaseMatrixDialect;
  const connection = environment.DATABASE_MATRIX_CONNECTION;
  if (connection === undefined || connection.trim() === '') {
    throw new Error('DATABASE_MATRIX_CONNECTION is required');
  }
  return {
    dialect,
    workingDirectory: path.resolve(
      fileURLToPath(new URL('..', import.meta.url)),
    ),
    arguments: [
      'vitest',
      'run',
      '--maxWorkers=1',
      ...databaseMatrixContractTests,
    ],
    environment: {
      ...environment,
      MOCK_OUTBOUND: 'true',
      [connectionVariables[dialect]]: connection,
    },
  };
}

export function generateDatabaseTlsFixtures(): {
  readonly directory: string;
  readonly environment: NodeJS.ProcessEnv;
} {
  const directory = mkdtempSync(
    path.join(tmpdir(), 'bridgekit-database-tls-'),
  );
  const caFile = path.join(directory, 'ca.pem');
  const keyFile = path.join(directory, 'client-key.pem');
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    keyFile,
    '-out',
    caFile,
    '-subj',
    '/CN=bridgekit-database-contract',
    '-addext',
    'subjectAltName=DNS:bridgekit-database-contract',
    '-days',
    '1',
  ], {
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  return {
    directory,
    environment: {
      TEST_DATABASE_TLS_CA_FILE: caFile,
      TEST_DATABASE_TLS_CERT_FILE: caFile,
      TEST_DATABASE_TLS_KEY_FILE: keyFile,
    },
  };
}

export function runDatabaseMatrix(
  dialect: string,
  environment: NodeJS.ProcessEnv = process.env,
): number {
  const plan = createDatabaseMatrixPlan(dialect, environment);
  const tlsFixtures = generateDatabaseTlsFixtures();
  try {
    const result = spawnSync('npx', plan.arguments, {
      cwd: plan.workingDirectory,
      env: {
        ...plan.environment,
        ...tlsFixtures.environment,
      },
      stdio: 'inherit',
    });
    if (result.error !== undefined) {
      throw result.error;
    }
    return result.status ?? 1;
  } finally {
    rmSync(tlsFixtures.directory, { recursive: true, force: true });
  }
}

function isMainModule(): boolean {
  return process.argv[1] !== undefined
    && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMainModule()) {
  const dialect = process.argv[2];
  if (dialect === undefined || process.argv.length !== 3) {
    throw new Error(
      'Usage: node scripts/test-database-matrix.ts <postgres|mysql|mariadb>',
    );
  }
  process.exitCode = runDatabaseMatrix(dialect);
}
