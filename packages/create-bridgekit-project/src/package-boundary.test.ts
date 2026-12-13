// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
);
const temporaryDirectories: string[] = [];
const initializerRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

describe('packed initializer package boundary', () => {
  it('runs its installed executable from an external directory', () => {
    const externalRoot = mkdtempSync(
      path.join(tmpdir(), 'bridgekit-packed-initializer-'),
    );
    temporaryDirectories.push(externalRoot);
    const archiveDirectory = path.join(externalRoot, 'archives');
    const archive = packInitializer(archiveDirectory);
    const targetDirectory = path.join(externalRoot, 'generated');

    execFileSync(
      'npm',
      [
        'exec',
        '--yes',
        '--offline',
        `--package=${archive}`,
        '--',
        'create-bridgekit-project',
        targetDirectory,
        '--template',
        'blank',
        '--name',
        '@example/packed-project',
        '--display-name',
        'Packed Project',
        '--no-install',
      ],
      {
        cwd: externalRoot,
        env: {
          ...process.env,
          npm_config_audit: 'false',
          npm_config_fund: 'false',
        },
        stdio: 'pipe',
      },
    );

    expect(existsSync(path.join(targetDirectory, 'package.json'))).toBe(true);
    expect(existsSync(
      path.join(targetDirectory, 'docs/technical/entities.md'),
    )).toBe(true);
  });

  it('contains only the reviewed executable, complete templates, and metadata', () => {
    const [pack] = JSON.parse(execFileSync(
      'npm',
      [
        'pack',
        '--workspace',
        '@niceandjunky/create-bridgekit-project',
        '--dry-run',
        '--json',
      ],
      {
        cwd: repositoryRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )) as Array<{ files: Array<{ path: string }> }>;
    const packedPaths = pack?.files.map(({ path: filePath }) => filePath) ?? [];
    const expectedTemplatePaths = ['blank', 'example'].flatMap((template) =>
      listFiles(path.join(initializerRoot, 'templates', template))
        .map((file) => `templates/${template}/${file}`),
    );
    const expectedDocumentationPaths = listFiles(
      path.join(repositoryRoot, 'docs/client-project'),
    ).map((file) => `dist/client-docs/${file}`);

    expect([...packedPaths].sort()).toEqual([
      'LICENSE',
      'NOTICE',
      'README.md',
      'package.json',
      'dist/cli.d.ts',
      'dist/cli.d.ts.map',
      'dist/cli.js',
      'dist/cli.js.map',
      'dist/generator.d.ts',
      'dist/generator.d.ts.map',
      'dist/generator.js',
      'dist/generator.js.map',
      'dist/index.d.ts',
      'dist/index.d.ts.map',
      'dist/index.js',
      'dist/index.js.map',
      ...expectedDocumentationPaths,
      ...expectedTemplatePaths,
    ].sort());

    const templatePaths = packedPaths
      .filter((filePath) => filePath.startsWith('templates/'));
    expect(templatePaths.some((filePath) =>
      /(?:^|\/)(?:dist|node_modules|coverage|\.cache)(?:\/|$)/u.test(filePath)
      || /(?:^|\/)\.env$/u.test(filePath)
      || /(?:^|\/)(?:\.git|\.npmrc)(?:\/|$)/u.test(filePath)
      || /\.(?:db|sqlite|pem|key)(?:-[a-z]+)?$/u.test(filePath),
    )).toBe(false);
  });

  it('keeps template dependencies pinned to the initializer release', () => {
    const initializerVersion = packageJson(initializerRoot).version;
    for (const template of ['blank', 'example']) {
      const manifest = packageJson(
        path.join(initializerRoot, 'templates', template),
      );
      expect(manifest.dependencies).toMatchObject({
        '@niceandjunky/bridgekit-baseline': '__BRIDGEKIT_VERSION__',
        '@niceandjunky/bridgekit-engine': '__BRIDGEKIT_VERSION__',
      });
      expect(manifest.dependencies)
        .not.toHaveProperty('@niceandjunky/bridgekit-example');
      expect(initializerVersion).toMatch(/^\d+\.\d+\.\d+(?:-.+)?$/u);
    }
  });

  it('rejects private, deep, and monorepo imports in template sources', () => {
    const source = ['blank', 'example'].flatMap((template) => {
      const root = path.join(initializerRoot, 'templates', template);
      return listFiles(root)
        .filter((file) => /\.(?:[cm]?js|tsx?)$/u.test(file))
        .map((file) => readFileSync(path.join(root, file), 'utf8'));
    }).join('\n');

    expect(source).not.toMatch(
      /@niceandjunky\/bridgekit-example/u,
    );
    expect(source).not.toMatch(
      /@niceandjunky\/bridgekit-(?:engine|baseline)\//u,
    );
    expect(source).not.toMatch(
      /(?:\.\.\/)+(?:packages|apps)\//u,
    );
  });
});

function packInitializer(destination: string): string {
  mkdirSync(destination, { recursive: true });
  execFileSync(
    'npm',
    [
      'pack',
      '--workspace',
      '@niceandjunky/create-bridgekit-project',
      '--pack-destination',
      destination,
    ],
    {
      cwd: repositoryRoot,
      stdio: 'pipe',
    },
  );
  const archive = readdirSync(destination)
    .find((entry) => entry.endsWith('.tgz'));
  if (archive === undefined) {
    throw new Error('npm pack did not create an initializer archive');
  }
  return path.join(destination, archive);
}

function listFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    return entry.isDirectory()
      ? listFiles(entryPath).map((nested) => `${entry.name}/${nested}`)
      : [entry.name];
  });
}

function packageJson(directory: string): {
  version: string;
  dependencies: Record<string, string>;
} {
  return JSON.parse(
    readFileSync(path.join(directory, 'package.json'), 'utf8'),
  ) as {
    version: string;
    dependencies: Record<string, string>;
  };
}
