// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeout?: number;
}

interface CommandFailure extends Error {
  stdout?: Buffer | string;
  stderr?: Buffer | string;
}

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const temporaryRoot = mkdtempSync(
  path.join(tmpdir(), 'bridgekit-package-smoke-'),
);
const consumerRoot = path.join(temporaryRoot, 'consumer');
const initializerRoot = path.join(temporaryRoot, 'initializer');
const generatedRoot = path.join(temporaryRoot, 'generated-project');
const coordinatedVersion = parseJson<{ version: string }>(
  readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'),
).version;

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

// prepack build logs share stdout with `npm pack --json`, so locate the
// archive on disk instead of parsing pack output.
function packPackage(workspace: string): string {
  const destination = mkdtempSync(path.join(temporaryRoot, 'pack-'));
  run('npm', [
    'pack',
    '--workspace',
    workspace,
    '--pack-destination',
    destination,
  ]);
  const archives = readdirSync(destination)
    .filter((entry) => entry.endsWith('.tgz'));
  if (archives.length !== 1) {
    throw new Error(
      `npm pack produced ${archives.length} archives for ${workspace}`,
    );
  }
  return path.join(destination, archives[0]);
}

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T;
}

function expectInvalidImport(specifier: string): void {
  const invalidSource = path.join(consumerRoot, 'src/invalid-import.ts');
  writeFileSync(invalidSource, `import * as invalid from '${specifier}';\nvoid invalid;\n`);
  try {
    run(process.execPath, [
      path.join(repositoryRoot, 'node_modules/typescript/bin/tsc'),
      '--noEmit',
      '--ignoreConfig',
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
    if (!(error instanceof Error)) {
      throw error;
    }
    const { stdout, stderr } = error as CommandFailure;
    const diagnostic = [stdout, stderr]
      .map((stream) => (Buffer.isBuffer(stream)
        ? stream.toString('utf8')
        : stream ?? ''))
      .join('\n');
    if (!diagnostic.includes('TS2307')
      || !diagnostic.includes(`Cannot find module '${specifier}'`)) {
      throw new Error(
        `Consumer failed for ${specifier} with an unexpected diagnostic:\n${diagnostic}`,
        { cause: error },
      );
    }
    return;
  }
  throw new Error(`Consumer unexpectedly resolved ${specifier}`);
}

try {
  const archives = [
    packPackage('@niceandjunky/bridgekit-engine'),
    packPackage('@niceandjunky/bridgekit-baseline'),
    packPackage('@niceandjunky/create-bridgekit-project'),
  ];

  cpSync(
    path.join(repositoryRoot, 'tests/package-smoke'),
    consumerRoot,
    { recursive: true },
  );
  run('npm', [
    'install',
    ...archives.slice(0, 2),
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
  expectInvalidImport('@niceandjunky/bridgekit-example');

  mkdirSync(initializerRoot, { recursive: true });
  run('tar', [
    '-xzf',
    archives[2]!,
    '-C',
    initializerRoot,
  ]);
  run(process.execPath, [
    path.join(initializerRoot, 'package/dist/index.js'),
    generatedRoot,
    '--name',
    '@example/bridgekit-blank',
    '--display-name',
    'Example Bridgekit Blank',
    '--no-install',
  ]);

  const generatedManifest = parseJson<{
    name: string;
    description: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  }>(
    readFileSync(path.join(generatedRoot, 'package.json'), 'utf8'),
  );
  if (
    generatedManifest.name !== '@example/bridgekit-blank' ||
    generatedManifest.description !== 'Example Bridgekit Blank'
  ) {
    throw new Error('Packed initializer did not substitute project identity');
  }
  for (const dependency of [
    '@niceandjunky/bridgekit-engine',
    '@niceandjunky/bridgekit-baseline',
  ]) {
    if (
      generatedManifest.dependencies?.[dependency] !== coordinatedVersion
    ) {
      throw new Error(
        `Generated dependency ${dependency} is not pinned to ` +
          coordinatedVersion,
      );
    }
  }
  if (
    generatedManifest.dependencies?.[
      '@niceandjunky/bridgekit-example'
    ] !== undefined
  ) {
    throw new Error('Generated project retained a private dependency');
  }
  if (!readFileSync(path.join(generatedRoot, '.gitignore'), 'utf8')
    .includes('node_modules/')) {
    throw new Error('Packed initializer did not restore the generated gitignore');
  }

  run('npm', [
    'install',
    archives[0]!,
    archives[1]!,
    '--no-audit',
    '--no-fund',
  ], {
    cwd: generatedRoot,
    timeout: 300_000,
  });
  run('npm', ['run', 'verify'], {
    cwd: generatedRoot,
    env: {
      ...process.env,
      MOCK_OUTBOUND: 'true',
    },
    timeout: 300_000,
  });

  process.stdout.write('Bridgekit package smoke passed.\n');
} finally {
  rmSync(temporaryRoot, { force: true, recursive: true });
}
