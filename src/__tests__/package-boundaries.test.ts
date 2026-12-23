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

const reviewedInitializerTemplatePaths = JSON.parse(readFileSync(
  path.join(
    repositoryRoot,
    'scripts/reviewed-initializer-template-paths.json',
  ),
  'utf8',
)) as string[];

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
  ...reviewedInitializerTemplatePaths,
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
