// SPDX-License-Identifier: Apache-2.0
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { generateProject } from './generator.js';
import {
  validateAppDatabaseConnection,
} from '../templates/blank/src/env.js';

const initializerRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const coordinatedVersion = (
  JSON.parse(
    readFileSync(path.join(initializerRoot, 'package.json'), 'utf8'),
  ) as { version: string }
).version;

describe('Example template generation', () => {
  it('materializes a standalone HR/Learning project with generated identity', async () => {
    const targetDirectory = path.join(
      mkdtempSync(path.join(tmpdir(), 'bridgekit-example-template-')),
      'acme-bridgekit',
    );

    await generateProject({
      directory: targetDirectory,
      displayName: 'Acme Learning Bridge',
      install: false,
      packageName: '@acme/learning-bridge',
      template: 'example',
    });

    const manifest = JSON.parse(
      readFileSync(path.join(targetDirectory, 'package.json'), 'utf8'),
    ) as {
      dependencies: Record<string, string>;
      description: string;
      name: string;
      private: boolean;
      scripts: Record<string, string>;
    };

    expect(manifest).toMatchObject({
      name: '@acme/learning-bridge',
      description: 'Acme Learning Bridge',
      private: true,
      dependencies: {
        '@niceandjunky/bridgekit-baseline': coordinatedVersion,
        '@niceandjunky/bridgekit-engine': coordinatedVersion,
      },
    });
    expect(manifest.dependencies).not.toHaveProperty(
      '@niceandjunky/bridgekit-example',
    );
    expect(manifest.scripts).toMatchObject({
      build: 'npm run clean && tsc -p tsconfig.build.json',
      sync: 'node --env-file-if-exists=.env dist/cli/bootstrap.js',
      'type-check': 'tsc --noEmit',
      verify: 'npm run type-check && npm run build && npm test',
    });
    expect(existsSync(path.join(targetDirectory, '.gitignore'))).toBe(true);
    const environment = readFileSync(
      path.join(targetDirectory, '.env.example'),
      'utf8',
    );
    expect(environment).toMatch(/^MOCK_OUTBOUND=true$/mu);
    expect(environment).toMatch(/^HR_CONNECTION_TYPE=$/mu);
    expect(environment).toMatch(/^LEARNING_CONNECTION_TYPE=$/mu);
    for (const prefix of ['APP', 'LEARNING']) {
      expect(environment).toMatch(
        new RegExp(`^${prefix}_TLS_ENABLED=$`, 'mu'),
      );
      expect(environment).toMatch(
        new RegExp(`^${prefix}_POOL_MAX_CONNECTIONS=$`, 'mu'),
      );
    }
    expect(environment).not.toMatch(/^HR_TLS_ENABLED=/mu);
    expect(environment).not.toMatch(/^HR_POOL_MAX_CONNECTIONS=/mu);
    expect(readFileSync(path.join(targetDirectory, 'README.md'), 'utf8'))
      .toContain('# Acme Learning Bridge');

    const generatedFiles = readdirWithDirectories(targetDirectory);
    expect(generatedFiles).toEqual(expect.arrayContaining([
      'src/cli/bootstrap.ts',
      'src/drivers/cornerstone/action-delivery-drivers.ts',
      'src/systems/app/sync/effects.ts',
      'src/systems/bootstrap-process.ts',
      'src/systems/learning/processes/hr-employee-updated.ts',
      'src/systems/learning/processes/hr-employee-sync.ts',
      'src/systems/app/migrations/014_canonical_person_employee.ts',
      'src/systems/app/migrations/015_canonical_employee_id.ts',
    ]));
    expect(generatedFiles.some((file) =>
      /(?:^|\/)(?:dist|node_modules|coverage|\.cache)(?:\/|$)/u.test(file)
      || /\.db(?:-[a-z]+)?$/u.test(file),
    )).toBe(false);

    const generatedContents = generatedFiles
      .map((file) => readFileSync(
        path.join(targetDirectory, file),
        'utf8',
      ))
      .join('\n');
    expect(generatedContents).not.toContain('__PACKAGE_NAME__');
    expect(generatedContents).not.toContain('__DISPLAY_NAME__');
    expect(generatedContents).not.toContain('__BRIDGEKIT_VERSION__');
    expect(generatedContents).not.toMatch(
      /@niceandjunky\/bridgekit-example(?:\/|['"])/u,
    );
    expect(generatedContents).toContain(
      'createAsyncEntityPersistenceContribution',
    );
    expect(generatedContents).not.toMatch(
      /\b(?:EntityPersistenceDatabase|createEntityPersistenceContribution|runEntityPersistenceMigrations|emptyEntityPersistenceContribution)\b/u,
    );
    expect(generatedContents).not.toMatch(
      /(?:^|['"])(?:\.\.\/)+(?:packages|apps)\//u,
    );
  });

  it('selects the Example template through the initializer CLI', () => {
    const targetDirectory = path.join(
      mkdtempSync(path.join(tmpdir(), 'bridgekit-example-cli-')),
      'acme-bridgekit',
    );

    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        path.join(initializerRoot, 'src/index.ts'),
        targetDirectory,
        '--name',
        '@acme/learning-bridge',
        '--display-name',
        'Acme Learning Bridge',
        '--template',
        'example',
        '--no-install',
      ],
      {
        cwd: initializerRoot,
        stdio: 'pipe',
      },
    );

    expect(
      existsSync(path.join(
        targetDirectory,
        'src/systems/bootstrap-process.ts',
      )),
    ).toBe(true);
  });

  it('materializes the supported APP Database connection model in Blank projects', async () => {
    const targetDirectory = path.join(
      mkdtempSync(path.join(tmpdir(), 'bridgekit-blank-template-')),
      'acme-bridgekit',
    );

    await generateProject({
      directory: targetDirectory,
      displayName: 'Acme Bridge',
      install: false,
      packageName: '@acme/bridge',
      template: 'blank',
    });

    const environment = readFileSync(
      path.join(targetDirectory, '.env.example'),
      'utf8',
    );
    const index = readFileSync(
      path.join(targetDirectory, 'src/index.ts'),
      'utf8',
    );
    expect(environment).toMatch(/^APP_CONNECTION_TYPE=sqlite$/mu);
    expect(environment).toMatch(/^APP_TLS_ENABLED=$/mu);
    expect(environment).toMatch(/^APP_POOL_MAX_CONNECTIONS=$/mu);
    expect(index).toContain('validateAppDatabaseConnection(environment)');
    expect(index).not.toContain("type: 'sqlite'");
  });

  it('validates generated Blank remote APP Database policy at its public helper', () => {
    expect(validateAppDatabaseConnection({
      APP_CONNECTION_TYPE: 'postgresql',
      APP_CONNECTION_STRING:
        'postgresql://bridgekit:secret@database.example.test/bridgekit',
      APP_TLS_ENABLED: 'true',
      APP_TLS_REJECT_UNAUTHORIZED: 'false',
      APP_TLS_SERVER_NAME: 'database.example.test',
      APP_POOL_MAX_CONNECTIONS: '9',
      APP_POOL_ACQUISITION_TIMEOUT_MS: '6000',
      APP_POOL_IDLE_TIMEOUT_MS: '40000',
    })).toEqual({
      type: 'postgres',
      connectionString:
        'postgresql://bridgekit:secret@database.example.test/bridgekit',
      tls: {
        enabled: true,
        rejectUnauthorized: false,
        serverName: 'database.example.test',
      },
      pool: {
        maxConnections: 9,
        acquisitionTimeoutMs: 6000,
        idleTimeoutMs: 40000,
      },
    });
    expect(() => validateAppDatabaseConnection({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      APP_TLS_ENABLED: 'true',
    })).toThrow('APP_TLS_ENABLED must be empty for sqlite APP Database');
  });
});

function readdirWithDirectories(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relativePath = entry.name;
    return entry.isDirectory()
      ? readdirWithDirectories(path.join(directory, entry.name))
        .map((nested) => `${relativePath}/${nested}`)
      : [relativePath];
  });
}
