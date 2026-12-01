// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const temporaryRoot = mkdtempSync(
  path.join(tmpdir(), 'bridgekit-package-smoke-'),
);
const consumerRoot = path.join(temporaryRoot, 'consumer');

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 180_000,
    ...options,
  });
}

function packPackage(workspace) {
  const output = run('npm', [
    'pack',
    '--workspace',
    workspace,
    '--pack-destination',
    temporaryRoot,
    '--json',
  ]);
  const [metadata] = JSON.parse(output);
  if (!metadata?.filename) {
    throw new Error(`npm pack did not return an archive for ${workspace}`);
  }
  return path.join(temporaryRoot, metadata.filename);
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

  const manifest = JSON.parse(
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

  process.stdout.write('Bridgekit package smoke passed.\n');
} finally {
  rmSync(temporaryRoot, { force: true, recursive: true });
}
