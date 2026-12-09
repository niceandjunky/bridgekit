// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const repositoryRoot = path.resolve(packageRoot, '../..');
const temporaryRoot = mkdtempSync(
  path.join(tmpdir(), 'bridgekit-baseline-consumer-'),
);
const engineVersion = (
  JSON.parse(readFileSync(
    path.join(repositoryRoot, 'packages/engine/package.json'),
    'utf8',
  )) as { version: string }
).version;
const baselineVersion = (
  JSON.parse(readFileSync(
    path.join(packageRoot, 'package.json'),
    'utf8',
  )) as { version: string }
).version;
const baselineArchive = path.join(
  temporaryRoot,
  `niceandjunky-bridgekit-baseline-${baselineVersion}.tgz`,
);
const engineArchive = path.join(
  temporaryRoot,
  `niceandjunky-bridgekit-engine-${engineVersion}.tgz`,
);
const publicRuntimeExports = [
  'ApiDriver',
  'DatabaseAdapterError',
  'SqliteDriver',
  'classifyHttpStatus',
  'classifySqliteFailure',
  'createDatabaseAdapter',
  'extractApiRetryHint',
  'isSuccessHttpStatus',
  'nextLinkPagination',
  'oauthAuthentication',
  'offsetLimitPagination',
  'pageNumberPagination',
  'shouldMockApiOutbound',
  'staticBearerAuthentication',
];

beforeAll(() => {
  for (const workspace of [
    '@niceandjunky/bridgekit-engine',
    '@niceandjunky/bridgekit-baseline',
  ]) {
    execFileSync('npm', [
      'pack',
      '--workspace',
      workspace,
      '--pack-destination',
      temporaryRoot,
      '--json',
    ], {
      cwd: repositoryRoot,
      env: {
        ...process.env,
        npm_config_dry_run: 'false',
      },
      stdio: 'pipe',
      timeout: 60_000,
    });
  }

  execFileSync('npm', ['init', '--yes'], {
    cwd: temporaryRoot,
    stdio: 'pipe',
    timeout: 60_000,
  });
  writeFileSync(path.join(temporaryRoot, 'package.json'), JSON.stringify({
    name: 'bridgekit-baseline-consumer',
    private: true,
    type: 'module',
  }));
  execFileSync('npm', [
    'install',
    engineArchive,
    baselineArchive,
    '--no-audit',
    '--no-fund',
  ], {
    cwd: temporaryRoot,
    env: {
      ...process.env,
      npm_config_dry_run: 'false',
    },
    stdio: 'pipe',
    timeout: 180_000,
  });

  writeFileSync(path.join(temporaryRoot, 'consumer.ts'), `
    import {
      ApiDriver,
      classifyHttpStatus,
      createDatabaseAdapter,
      staticBearerAuthentication,
      type ApiResponse,
    } from '@niceandjunky/bridgekit-baseline';

    const driver = new ApiDriver({
      baseUrl: 'https://vendor.example.test',
      authentication: staticBearerAuthentication('secret'),
      mockOutbound: true,
    });
    const response: ApiResponse<{ mock: boolean }> =
      await driver.request<{ mock: boolean }>({ path: '/records' });
    const database = await createDatabaseAdapter({
      type: 'sqlite',
      connectionString: ':memory:',
    });
    await database.execute('CREATE TABLE records (active BOOLEAN)');
    await database.execute(
      'INSERT INTO records (active) VALUES (?)',
      [true],
    );
    const records = await database.execute<{ active: boolean }>(
      'SELECT active FROM records',
    );
    const health = await database.health();
    await database.close();
    console.log(
      classifyHttpStatus(response.httpStatus),
      response.body.mock,
      records.rows[0]?.active,
      health.healthy,
    );
  `);
  writeFileSync(path.join(temporaryRoot, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      strict: true,
      skipLibCheck: true,
      outDir: 'consumer',
      target: 'ES2023',
    },
    include: ['consumer.ts'],
  }));
}, 180_000);

afterAll(() => {
  rmSync(temporaryRoot, { force: true, recursive: true });
});

describe('packed Baseline package', () => {
  it('publishes and runs only its package-root public surface', () => {
    const manifest = JSON.parse(readFileSync(
      path.join(packageRoot, 'package.json'),
      'utf8',
    )) as {
      dependencies: Readonly<Record<string, string>>;
      exports: Record<string, unknown>;
    };
    const entries = execFileSync('tar', ['-tzf', baselineArchive], {
      encoding: 'utf8',
      timeout: 60_000,
    }).trim().split('\n');

    expect(Object.keys(manifest.exports)).toEqual(['.']);
    expect(manifest.dependencies['@niceandjunky/bridgekit-engine'])
      .toBe(engineVersion);
    expect(entries).toEqual(expect.arrayContaining([
      'package/dist/index.js',
      'package/dist/index.d.ts',
      'package/dist/index.js.map',
      'package/LICENSE',
      'package/NOTICE',
      'package/README.md',
    ]));
    expect(entries.some((entry) => /(?:src|test|fixture)/i.test(entry)))
      .toBe(false);

    execFileSync(process.execPath, [
      path.join(repositoryRoot, 'node_modules/typescript/bin/tsc'),
      '--project',
      path.join(temporaryRoot, 'tsconfig.json'),
    ], {
      cwd: temporaryRoot,
      stdio: 'pipe',
      timeout: 60_000,
    });

    const output = execFileSync(process.execPath, [
      path.join(temporaryRoot, 'consumer', 'consumer.js'),
    ], {
      cwd: temporaryRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
    });
    const exportNames = execFileSync(process.execPath, [
      '--input-type=module',
      '--eval',
      [
        "import * as baseline from '@niceandjunky/bridgekit-baseline';",
        'console.log(JSON.stringify(Object.keys(baseline).sort()));',
      ].join('\n'),
    ], {
      cwd: temporaryRoot,
      encoding: 'utf8',
      timeout: 60_000,
    });

    expect(output.trim()).toBe('success true true true');
    expect(JSON.parse(exportNames) as unknown).toEqual(
      publicRuntimeExports.sort(),
    );
  }, 300_000);
});
