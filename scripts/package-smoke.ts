// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

interface PackMetadata {
  filename?: string;
}

interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeout?: number;
}

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const temporaryRoot = mkdtempSync(
  path.join(tmpdir(), 'bridgekit-package-smoke-'),
);
const consumerRoot = path.join(temporaryRoot, 'consumer');

function run(
  command: string,
  args: readonly string[],
  options: RunOptions = {},
): string {
  return execFileSync(command, args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 180_000,
    ...options,
  });
}

function packPackage(workspace: string): string {
  const output = run('npm', [
    'pack',
    '--workspace',
    workspace,
    '--pack-destination',
    temporaryRoot,
    '--json',
  ]);
  const [metadata] = parseJson<PackMetadata[]>(output);
  if (!metadata?.filename) {
    throw new Error(`npm pack did not return an archive for ${workspace}`);
  }
  return path.join(temporaryRoot, metadata.filename);
}

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T;
}

function expectInvalidImport(specifier: string): void {
  const invalidSource = path.join(consumerRoot, 'src/invalid-import.ts');
  writeFileSync(invalidSource, `import '${specifier}';\n`);
  try {
    run(process.execPath, [
      path.join(repositoryRoot, 'node_modules/typescript/bin/tsc'),
      '--noEmit',
      '--strict',
      '--module',
      'NodeNext',
      '--moduleResolution',
      'NodeNext',
      '--target',
      'ES2023',
      invalidSource,
    ], {
      cwd: consumerRoot,
    });
  } catch (error) {
    if (!(error instanceof Error) || error.message.length === 0) {
      throw error;
    }
    return;
  }
  throw new Error(`Consumer unexpectedly resolved ${specifier}`);
}

try {
  const archives = [
    packPackage('@niceandjunky/bridgekit-engine'),
    packPackage('@niceandjunky/bridgekit-baseline'),
  ];

  cpSync(
    path.join(repositoryRoot, 'tests/package-smoke'),
    consumerRoot,
    { recursive: true },
  );
  run('npm', [
    'install',
    ...archives,
    '--no-audit',
    '--no-fund',
  ], {
    cwd: consumerRoot,
  });

  const manifest = parseJson<{
    dependencies?: Record<string, string>;
  }>(
    readFileSync(path.join(consumerRoot, 'package.json'), 'utf8'),
  );
  const directDependencies = Object.keys(manifest.dependencies ?? {}).sort();
  const expectedDirectDependencies = [
    '@niceandjunky/bridgekit-baseline',
    '@niceandjunky/bridgekit-engine',
  ];
  if (JSON.stringify(directDependencies) !== JSON.stringify(expectedDirectDependencies)) {
    throw new Error(
      `Consumer installed unexpected direct dependencies: ${directDependencies.join(', ')}`,
    );
  }

  run(process.execPath, [
    path.join(repositoryRoot, 'node_modules/typescript/bin/tsc'),
    '--project',
    path.join(consumerRoot, 'tsconfig.json'),
  ], {
    cwd: consumerRoot,
  });
  const output = run(process.execPath, [
    path.join(consumerRoot, 'dist/index.js'),
  ], {
    cwd: consumerRoot,
    env: {
      ...process.env,
      MOCK_OUTBOUND: 'true',
    },
  });
  if (!output.includes('source:baseline')) {
    throw new Error('Packed consumer did not use both public package roots');
  }

  expectInvalidImport('@niceandjunky/bridgekit-undeclared');
  expectInvalidImport('@niceandjunky/bridgekit-engine/dist/engine-runtime.js');
  expectInvalidImport('@niceandjunky/bridgekit-hr-learning');

  process.stdout.write('Bridgekit package smoke passed.\n');
} finally {
  rmSync(temporaryRoot, { force: true, recursive: true });
}
