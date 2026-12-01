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
      'dist/index.d.ts',
      'dist/index.js.map',
      'dist/index.d.ts.map',
      'dist/engine-runtime.js',
      'dist/engine-runtime.d.ts',
      'dist/persistence/database.js',
    ],
  },
  {
    name: '@niceandjunky/bridgekit-baseline',
    directory: 'packages/baseline',
    runtimeFiles: [
      'dist/index.js',
      'dist/index.d.ts',
      'dist/index.js.map',
      'dist/index.d.ts.map',
      'dist/api/api-driver.js',
      'dist/api/api-driver.d.ts',
      'dist/sqlite/sqlite-driver.js',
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
    expect(manifest.files).toEqual(expect.arrayContaining([
      'dist',
      'LICENSE',
      'NOTICE',
      'README.md',
    ]));
  });

  it('contains runtime, declarations, maps, and package assets only', () => {
    expect(packedPaths).toEqual(expect.arrayContaining([
      'package.json',
      'LICENSE',
      'NOTICE',
      'README.md',
      ...workspace.runtimeFiles,
    ]));
    expect(packedPaths.filter((filePath) =>
      !filePath.startsWith('dist/')
      && !['package.json', 'LICENSE', 'NOTICE', 'README.md'].includes(filePath)
    )).toEqual([]);
    expect(packedPaths.some((filePath) =>
      /(?:^|\/)(?:tests?|fixtures?|apps?|src)(?:\/|$)/i.test(filePath)
    )).toBe(false);
    expect(packedPaths.some((filePath) =>
      /hr-learning|cornerstone|zellis/i.test(filePath)
    )).toBe(false);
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
