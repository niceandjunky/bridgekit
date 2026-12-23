// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);
const packageWorkspaces = [
  {
    name: '@niceandjunky/bridgekit-engine',
    directory: 'packages/engine',
    runtimeFiles: [
      'dist/index.js',
      'dist/index.js.map',
      'dist/index.d.ts',
      'dist/workers/action-delivery-worker.js',
      'dist/workers/action-delivery-worker.js.map',
      'dist/workers/cleanup-worker.js',
      'dist/workers/cleanup-worker.js.map',
      'dist/workers/processing-worker.js',
      'dist/workers/processing-worker.js.map',
      'dist/workers/sync-schedule-worker.js',
      'dist/workers/sync-schedule-worker.js.map',
    ],
  },
  {
    name: '@niceandjunky/bridgekit-baseline',
    directory: 'packages/baseline',
    runtimeFiles: [
      'dist/index.js',
      'dist/index.js.map',
      'dist/index.d.ts',
    ],
  },
] as const;

interface PackFile {
  path: string;
}

interface PackResult {
  files: PackFile[];
}

const reviewedInitializerPackPaths = [
  'LICENSE',
  'NOTICE',
  'README.md',
  'dist/cli.d.ts',
  'dist/cli.d.ts.map',
  'dist/cli.js',
  'dist/cli.js.map',
  'dist/client-docs/README.md',
  'dist/client-docs/manifest.json',
  'dist/client-docs/common/AGENTS.md',
  'dist/client-docs/common/CLAUDE.md',
  'dist/client-docs/common/docs/adr/README.md',
  'dist/client-docs/common/docs/agents/README.md',
  'dist/client-docs/common/docs/technical/README.md',
  'dist/client-docs/common/docs/technical/entities.md',
  'dist/client-docs/common/docs/technical/sync-jobs.md',
  'dist/client-docs/common/docs/technical/vendor-adapters.md',
  'dist/client-docs/common/docs/technical/webhooks.md',
  'dist/client-docs/templates/blank/GLOSSARY.md',
  'dist/client-docs/templates/blank/README.md',
  'dist/client-docs/templates/blank/docs/business/README.md',
  'dist/client-docs/templates/example/GLOSSARY.md',
  'dist/client-docs/templates/example/README.md',
  'dist/client-docs/templates/example/docs/business/README.md',
  'dist/generator.d.ts',
  'dist/generator.d.ts.map',
  'dist/generator.js',
  'dist/generator.js.map',
  'dist/index.d.ts',
  'dist/index.d.ts.map',
  'dist/index.js',
  'dist/index.js.map',
  'package.json',
  'templates/blank/.env.example',
  'templates/blank/gitignore',
  'templates/blank/LICENSE',
  'templates/blank/NOTICE',
  'templates/blank/package.json',
  'templates/blank/src/entities/organisation.ts',
  'templates/blank/src/entities/person.ts',
  'templates/blank/src/env.ts',
  'templates/blank/src/index.ts',
  'templates/blank/src/migrations/001_organisation.ts',
  'templates/blank/src/migrations/002_person.ts',
  'templates/blank/src/persistence.ts',
  'templates/blank/src/server.ts',
  'templates/blank/test/persistence.test.ts',
  'templates/blank/test/runtime.test.ts',
  'templates/blank/tsconfig.build.json',
  'templates/blank/tsconfig.json',
  'templates/blank/vitest.config.ts',
  'templates/example/.env.example',
  'templates/example/gitignore',
  'templates/example/LICENSE',
  'templates/example/NOTICE',
  'templates/example/package.json',
  'templates/example/src/cli/bootstrap-start-guidance.ts',
  'templates/example/src/cli/bootstrap.ts',
  'templates/example/src/cli/sync-schedule-command.ts',
  'templates/example/src/drivers/core/hr-employee-polling-driver.test.ts',
  'templates/example/src/drivers/core/hr-employee-polling-driver.ts',
  'templates/example/src/drivers/cornerstone/action-delivery-drivers.ts',
  'templates/example/src/drivers/cornerstone/learning-client.test.ts',
  'templates/example/src/drivers/cornerstone/learning-client.ts',
  'templates/example/src/drivers/cornerstone/learning-employee-source.test.ts',
  'templates/example/src/drivers/cornerstone/learning-employee-source.ts',
  'templates/example/src/drivers/cornerstone/learning-operation.ts',
  'templates/example/src/drivers/cornerstone/learning-sqlite-driver.test.ts',
  'templates/example/src/drivers/cornerstone/learning-sqlite-driver.ts',
  'templates/example/src/drivers/sqlite/hr-employee-polling-driver.test.ts',
  'templates/example/src/drivers/sqlite/hr-employee-polling-driver.ts',
  'templates/example/src/drivers/sqlite/hr-employee-snapshot-source.ts',
  'templates/example/src/drivers/sqlite/hr-employee-source.ts',
  'templates/example/src/drivers/sqlite/learning-employee-snapshot-source.ts',
  'templates/example/src/env.test.ts',
  'templates/example/src/env.ts',
  'templates/example/src/index.ts',
  'templates/example/src/server.ts',
  'templates/example/src/systems/app/entities/employee-reconciliation.ts',
  'templates/example/src/systems/app/entities/employee.test.ts',
  'templates/example/src/systems/app/entities/employee.ts',
  'templates/example/src/systems/app/entities/person.ts',
  'templates/example/src/systems/app/entity-persistence.mysql.test.ts',
  'templates/example/src/systems/app/entity-persistence.ts',
  'templates/example/src/systems/app/migrations/014_canonical_person_employee.ts',
  'templates/example/src/systems/app/migrations/015_canonical_employee_id.ts',
  'templates/example/src/systems/app/processes.ts',
  'templates/example/src/systems/app/sync/bootstrap-review.ts',
  'templates/example/src/systems/app/sync/effects.ts',
  'templates/example/src/systems/app/sync/employee-bootstrap.ts',
  'templates/example/src/systems/app/sync/employee-snapshot.ts',
  'templates/example/src/systems/bootstrap-process.ts',
  'templates/example/src/systems/contracts/person-employee.registry.ts',
  'templates/example/src/systems/contracts/registry.test.ts',
  'templates/example/src/systems/contribution.test.ts',
  'templates/example/src/systems/contribution.ts',
  'templates/example/src/systems/hr/entities/employee.ts',
  'templates/example/src/systems/hr/events/employee.ts',
  'templates/example/src/systems/hr/sync/employee-polling.ts',
  'templates/example/src/systems/hr/sync/polling-driver.test.ts',
  'templates/example/src/systems/hr/sync/polling-driver.ts',
  'templates/example/src/systems/learning/entities/employee.ts',
  'templates/example/src/systems/learning/processes/hr-employee-identity.ts',
  'templates/example/src/systems/learning/processes/hr-employee-sync.ts',
  'templates/example/src/systems/learning/processes/hr-employee-updated.ts',
  'templates/example/src/systems/learning/processes/hr-new-employee-joins.ts',
  'templates/example/src/systems/registry.test.ts',
  'templates/example/src/systems/registry.ts',
  'templates/example/src/systems/system-database-sessions.ts',
  'templates/example/tsconfig.build.json',
  'templates/example/tsconfig.json',
  'templates/example/vitest.config.ts',
] as const;

beforeAll(() => {
  execFileSync(
    'npm',
    ['run', 'build:engine'],
    {
      cwd: repositoryRoot,
      stdio: 'pipe',
      timeout: 120_000,
    },
  );
  execFileSync(
    'npm',
    ['run', 'build:baseline'],
    {
      cwd: repositoryRoot,
      stdio: 'pipe',
      timeout: 120_000,
    },
  );
  execFileSync(
    'npm',
    ['run', 'build:initializer'],
    {
      cwd: repositoryRoot,
      stdio: 'pipe',
      timeout: 120_000,
    },
  );
}, 120_000);

describe.each(packageWorkspaces)('$name package boundary', (workspace) => {
  const packageRoot = path.join(repositoryRoot, workspace.directory);
  const manifest = JSON.parse(
    readFileSync(path.join(packageRoot, 'package.json'), 'utf8'),
  ) as {
    dependencies: Record<string, string>;
    exports: Record<string, unknown>;
    files: string[];
  };
  let packedPaths: string[];

  beforeAll(() => {
    const [result] = JSON.parse(execFileSync(
      'npm',
      ['pack', '--workspace', workspace.name, '--dry-run', '--json', '--ignore-scripts'],
      {
        cwd: repositoryRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 60_000,
      },
    )) as PackResult[];
    packedPaths = result?.files.map(({ path: filePath }) => filePath) ?? [];
  }, 60_000);

  it('publishes only its package root', () => {
    expect(Object.keys(manifest.exports)).toEqual(['.']);
    expect([...manifest.files].sort()).toEqual([
      'LICENSE',
      'NOTICE',
      'README.md',
      ...workspace.runtimeFiles,
    ].sort());
  });

  it('contains exactly the reviewed runtime, declaration, map, and asset files', () => {
    expect([...packedPaths].sort()).toEqual([
      'package.json',
      'LICENSE',
      'NOTICE',
      'README.md',
      ...workspace.runtimeFiles,
    ].sort());
  });
});

describe('external consumer imports', () => {
  it('uses only declared package-root dependencies', () => {
    const consumerSource = readFileSync(
      path.join(repositoryRoot, 'tests/package-smoke/src/index.ts'),
      'utf8',
    );
    const packageImports = [...consumerSource.matchAll(
      /from ['"]([^'"]+)['"]/g,
    )].map((match) => match[1])
      .filter((specifier) => !specifier.startsWith('.') && !specifier.startsWith('node:'))
      .sort();

    expect(packageImports).toEqual([
      '@niceandjunky/bridgekit-baseline',
      '@niceandjunky/bridgekit-engine',
    ]);
    expect(consumerSource).not.toMatch(
      /from ['"](?:bridgekit\/|@niceandjunky\/bridgekit-(?:engine|baseline)\/|(?:\.\.\/)+(?:src|packages|apps)\/)/,
    );
  });

  it('keeps Engine below Baseline in dependency direction', () => {
    const engineManifest = packageManifest('packages/engine');
    const baselineManifest = packageManifest('packages/baseline');

    expect(engineManifest.dependencies)
      .not.toHaveProperty('@niceandjunky/bridgekit-baseline');
    expect(
      baselineManifest.dependencies['@niceandjunky/bridgekit-engine'],
    ).toBe(engineManifest.version);
  });
});

describe('coordinated release manifests', () => {
  it('pins the published packages and private example to one version', () => {
    const rootManifest = packageManifest('.');
    const engineManifest = packageManifest('packages/engine');
    const baselineManifest = packageManifest('packages/baseline');
    const initializerManifest = packageManifest(
      'packages/create-bridgekit-project',
    );
    const clientManifest = packageManifest('apps/example');
    const releaseVersion = rootManifest.version;

    expect(rootManifest.private).toBe(true);
    expect([
      engineManifest.version,
      baselineManifest.version,
      initializerManifest.version,
      clientManifest.version,
    ]).toEqual([
      releaseVersion,
      releaseVersion,
      releaseVersion,
      releaseVersion,
    ]);
    expect(rootManifest.dependencies)
      .toMatchObject({
        '@niceandjunky/bridgekit-baseline': releaseVersion,
        '@niceandjunky/bridgekit-engine': releaseVersion,
        '@niceandjunky/bridgekit-example': releaseVersion,
      });
    expect(baselineManifest.dependencies)
      .toHaveProperty('@niceandjunky/bridgekit-engine', releaseVersion);
    expect(clientManifest.dependencies)
      .toMatchObject({
        '@niceandjunky/bridgekit-baseline': releaseVersion,
        '@niceandjunky/bridgekit-engine': releaseVersion,
      });
    expect(initializerManifest.dependencies ?? {}).toEqual({});
    for (const template of ['blank', 'example']) {
      const templateManifest = packageManifest(
        `packages/create-bridgekit-project/templates/${template}`,
      );
      expect(templateManifest.dependencies).toMatchObject({
        '@niceandjunky/bridgekit-baseline': '__BRIDGEKIT_VERSION__',
        '@niceandjunky/bridgekit-engine': '__BRIDGEKIT_VERSION__',
      });
      expect(templateManifest.dependencies)
        .not.toHaveProperty('@niceandjunky/bridgekit-example');
    }
  });
});

describe('project initializer package', () => {
  const initializerRoot = path.join(
    repositoryRoot,
    'packages/create-bridgekit-project',
  );
  const manifest = JSON.parse(readFileSync(
    path.join(initializerRoot, 'package.json'),
    'utf8',
  )) as {
    bin: Record<string, string>;
    dependencies?: Record<string, string>;
    files: string[];
  };

  it('publishes one executable with no runtime private workspace dependency', () => {
    expect(Object.keys(manifest.bin)).toEqual([
      'create-bridgekit-project',
    ]);
    expect(manifest.dependencies ?? {}).toEqual({});
    expect([...manifest.files].sort()).toEqual([
      'LICENSE',
      'NOTICE',
      'README.md',
      'dist',
      'templates/blank',
      'templates/example',
    ].sort());
  });

  it('packs both complete template trees without generated leakage', () => {
    const [result] = JSON.parse(execFileSync(
      'npm',
      [
        'pack',
        '--workspace',
        '@niceandjunky/create-bridgekit-project',
        '--dry-run',
        '--json',
        '--ignore-scripts',
      ],
      {
        cwd: repositoryRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 60_000,
      },
    )) as PackResult[];
    const packedPaths = result?.files.map(({ path: filePath }) => filePath)
      ?? [];

    expect([...packedPaths].sort()).toEqual(
      [...reviewedInitializerPackPaths].sort(),
    );
    const packedTemplatePaths = packedPaths
      .filter((packedPath) => packedPath.startsWith('templates/'));
    expect(packedTemplatePaths.some((packedPath) =>
      /(?:^|\/)(?:dist|node_modules|coverage|\.cache)(?:\/|$)/u.test(packedPath)
      || /(?:^|\/)\.env$/u.test(packedPath)
      || /(?:^|\/)(?:\.git|\.npmrc)(?:\/|$)/u.test(packedPath)
      || /\.(?:db|sqlite|pem|key)(?:-[a-z]+)?$/u.test(packedPath),
    )).toBe(false);
  });
});

describe('package release policy', () => {
  it('publishes only reviewed releases in dependency order', () => {
    const workflow = readFileSync(
      path.join(repositoryRoot, '.github/workflows/package-release.yml'),
      'utf8',
    );

    expect(workflow).toContain('types: [published]');
    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).toContain('id-token: write');
    expect(workflow).not.toMatch(/^\s+pull_request:/m);
    expect(workflow).toMatch(/npm run package:smoke/);
    expect(workflow).toMatch(
      /npm publish --workspace @niceandjunky\/bridgekit-engine --provenance --access public/,
    );
    expect(workflow).toMatch(
      /npm publish --workspace @niceandjunky\/bridgekit-baseline --provenance --access public/,
    );
    expect(workflow).toMatch(
      /npm publish --workspace @niceandjunky\/create-bridgekit-project --provenance --access public/,
    );
    expect(workflow).not.toContain('--tag compatibility');
    expect(workflow).not.toMatch(/npm publish\s+--provenance\s+--access public(?!\s+--workspace)/);

    const enginePublish = workflow.indexOf(
      'npm publish --workspace @niceandjunky/bridgekit-engine --provenance --access public',
    );
    const engineAvailability = workflow.indexOf(
      'wait-for-package @niceandjunky/bridgekit-engine',
    );
    const baselinePublish = workflow.indexOf(
      'npm publish --workspace @niceandjunky/bridgekit-baseline --provenance --access public',
    );
    const baselineAvailability = workflow.indexOf(
      'wait-for-package @niceandjunky/bridgekit-baseline',
    );
    const initializerPublish = workflow.indexOf(
      'npm publish --workspace @niceandjunky/create-bridgekit-project --provenance --access public',
    );
    const initializerAvailability = workflow.indexOf(
      'wait-for-package @niceandjunky/create-bridgekit-project',
    );

    expect(enginePublish).toBeGreaterThan(-1);
    expect(engineAvailability).toBeGreaterThan(enginePublish);
    expect(baselinePublish).toBeGreaterThan(engineAvailability);
    expect(baselineAvailability).toBeGreaterThan(baselinePublish);
    expect(initializerPublish).toBeGreaterThan(baselineAvailability);
    expect(initializerAvailability).toBeGreaterThan(initializerPublish);
  });

  it('repeats the consumer smoke test against published registry packages', () => {
    const workflow = readFileSync(
      path.join(repositoryRoot, '.github/workflows/package-release.yml'),
      'utf8',
    );
    const initializerAvailability = workflow.indexOf(
      'wait-for-package @niceandjunky/create-bridgekit-project',
    );
    const registrySmoke = workflow.lastIndexOf('npm run package:smoke');

    expect(workflow).toContain('BRIDGEKIT_PACKAGE_SOURCE: registry');
    expect(workflow).toContain(
      'BRIDGEKIT_PACKAGE_VERSION: ${{ steps.release-metadata.outputs.version }}',
    );
    expect(registrySmoke).toBeGreaterThan(initializerAvailability);
  });

  it('validates each packed artifact scope and coordinated version', () => {
    const workflow = readFileSync(
      path.join(repositoryRoot, '.github/workflows/package-release.yml'),
      'utf8',
    );

    expect(workflow).toContain(
      'tar -xOf "$archive" package/package.json',
    );
    expect(workflow).toContain(
      '[[ "$package_version" != "$RELEASE_VERSION" ]]',
    );
    expect(workflow).toContain(
      '[[ -n "${validated_packages[$package_name]+x}" ]]',
    );
  });
});

function packageManifest(
  directory: string,
): {
  version: string;
  dependencies: Record<string, string>;
  private?: boolean;
} {
  return JSON.parse(
    readFileSync(path.join(repositoryRoot, directory, 'package.json'), 'utf8'),
  ) as {
    version: string;
    dependencies: Record<string, string>;
    private?: boolean;
  };
}
