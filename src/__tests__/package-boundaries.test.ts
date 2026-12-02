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
  it('pins every release artifact to the same public version', () => {
    const rootManifest = packageManifest('.');
    const engineManifest = packageManifest('packages/engine');
    const baselineManifest = packageManifest('packages/baseline');
    const clientManifest = packageManifest('apps/hr-learning');
    const releaseVersion = rootManifest.version;

    expect(releaseVersion).toBe('0.2.0');
    expect([
      engineManifest.version,
      baselineManifest.version,
      clientManifest.version,
    ]).toEqual([
      releaseVersion,
      releaseVersion,
      releaseVersion,
    ]);
    expect(rootManifest.dependencies)
      .toMatchObject({
        '@niceandjunky/bridgekit-baseline': releaseVersion,
        '@niceandjunky/bridgekit-engine': releaseVersion,
        '@niceandjunky/bridgekit-hr-learning': releaseVersion,
      });
    expect(baselineManifest.dependencies)
      .toHaveProperty('@niceandjunky/bridgekit-engine', releaseVersion);
    expect(clientManifest.dependencies)
      .toMatchObject({
        '@niceandjunky/bridgekit-baseline': releaseVersion,
        '@niceandjunky/bridgekit-engine': releaseVersion,
      });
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
      /npm publish --provenance --access public --tag compatibility/,
    );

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
    const facadePublish = workflow.lastIndexOf(
      'npm publish --provenance --access public',
    );

    expect(enginePublish).toBeGreaterThan(-1);
    expect(engineAvailability).toBeGreaterThan(enginePublish);
    expect(baselinePublish).toBeGreaterThan(engineAvailability);
    expect(baselineAvailability).toBeGreaterThan(baselinePublish);
    expect(facadePublish).toBeGreaterThan(baselineAvailability);
  });
});

function packageManifest(
  directory: string,
): {
  version: string;
  dependencies: Record<string, string>;
} {
  return JSON.parse(
    readFileSync(path.join(repositoryRoot, directory, 'package.json'), 'utf8'),
  ) as {
    version: string;
    dependencies: Record<string, string>;
  };
}
