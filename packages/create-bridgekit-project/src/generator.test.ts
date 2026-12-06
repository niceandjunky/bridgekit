// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const initializerRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const coordinatedVersion = (
  JSON.parse(
    readFileSync(path.join(initializerRoot, 'package.json'), 'utf8'),
  ) as { version: string }
).version;

describe('create Bridgekit project executable', () => {
  it('generates a standalone Blank Starter with the requested identity', () => {
    const targetDirectory = path.join(
      mkdtempSync(path.join(tmpdir(), 'bridgekit-initializer-')),
      'acme-bridgekit',
    );

    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        path.join(initializerRoot, 'src/index.ts'),
        '--directory',
        targetDirectory,
        '--name',
        '@acme/bridgekit-project',
        '--display-name',
        'Acme Bridgekit Project',
        '--template',
        'blank',
        '--no-install',
      ],
      {
        cwd: initializerRoot,
        stdio: 'pipe',
      },
    );

    const manifest = JSON.parse(
      readFileSync(
        path.join(targetDirectory, 'package.json'),
        'utf8',
      ),
    ) as {
      name: string;
      description: string;
      dependencies: Record<string, string>;
    };

    expect(manifest.name).toBe('@acme/bridgekit-project');
    expect(manifest.description).toBe('Acme Bridgekit Project');
    expect(manifest.dependencies).not.toHaveProperty(
      '@niceandjunky/bridgekit-example',
    );
    expect(manifest.dependencies).toMatchObject({
      '@niceandjunky/bridgekit-baseline': coordinatedVersion,
      '@niceandjunky/bridgekit-engine': coordinatedVersion,
    });
    expect(existsSync(path.join(targetDirectory, '.gitignore'))).toBe(true);
  });

  it('copies a complete sanitized Blank Starter into an empty directory', () => {
    const targetDirectory = mkdtempSync(
      path.join(tmpdir(), 'bridgekit-initializer-empty-'),
    );

    runInitializer(targetDirectory, '--no-install');

    const expectedFiles = [
      '.env.example',
      '.gitignore',
      'LICENSE',
      'NOTICE',
      'README.md',
      'package.json',
      'src/entities/organisation.ts',
      'src/entities/person.ts',
      'src/env.ts',
      'src/index.ts',
      'src/persistence.ts',
      'src/server.ts',
      'test/persistence.test.ts',
      'test/runtime.test.ts',
      'tsconfig.build.json',
      'tsconfig.json',
      'vitest.config.ts',
    ];
    expect(expectedFiles.every((file) =>
      readdirWithDirectories(targetDirectory).includes(file),
    )).toBe(true);
    expect(readdirWithDirectories(targetDirectory).some((file) =>
      /(?:^|\/)(?:dist|node_modules|coverage|\.cache)(?:\/|$)/u.test(file)
      || /\.db(?:-[a-z]+)?$/u.test(file),
    )).toBe(false);
  });

  it('rejects a non-empty target without overwriting it', () => {
    const targetDirectory = mkdtempSync(
      path.join(tmpdir(), 'bridgekit-initializer-occupied-'),
    );
    const sentinelPath = path.join(targetDirectory, 'keep.txt');
    writeFileSync(sentinelPath, 'preserve me');

    expect(() => runInitializer(
      targetDirectory,
      '--no-install',
    )).toThrow(/not empty/u);
    expect(readFileSync(sentinelPath, 'utf8')).toBe('preserve me');
  });

  it('escapes a requested display name in generated JSON', () => {
    const targetDirectory = mkdtempSync(
      path.join(tmpdir(), 'bridgekit-initializer-name-'),
    );

    runInitializer(
      targetDirectory,
      '--no-install',
      '--display-name',
      'Acme "Quoted" Bridgekit',
    );

    const manifest = JSON.parse(
      readFileSync(path.join(targetDirectory, 'package.json'), 'utf8'),
    ) as { description: string };
    expect(manifest.description).toBe('Acme "Quoted" Bridgekit');
  });
});

function runInitializer(
  targetDirectory: string,
  ...arguments_: string[]
): void {
  execFileSync(
    process.execPath,
    [
      '--import',
      'tsx',
      path.join(initializerRoot, 'src/index.ts'),
      '--directory',
      targetDirectory,
      '--name',
      '@acme/bridgekit-project',
      '--display-name',
      'Acme Bridgekit Project',
      '--template',
      'blank',
      ...arguments_,
    ],
    {
      cwd: initializerRoot,
      stdio: 'pipe',
    },
  );
}

function readdirWithDirectories(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relativePath = entry.name;
    return entry.isDirectory()
      ? readdirWithDirectories(path.join(directory, entry.name))
        .map((nested) => `${relativePath}/${nested}`)
      : [relativePath];
  });
}
