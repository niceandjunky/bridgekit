// SPDX-License-Identifier: Apache-2.0
import {
  execFileSync,
  spawn,
  type ChildProcessByStdio,
} from 'node:child_process';
import type { Readable } from 'node:stream';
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
import { createServer } from 'node:net';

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
const generatedExampleRoot = path.join(
  temporaryRoot,
  'generated-example-project',
);
const coordinatedVersion = parseJson<{ version: string }>(
  readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'),
).version;
type ChildProcessWithPipedOutput = ChildProcessByStdio<
  null,
  Readable,
  Readable
>;

function run(
  command: string,
  args: readonly string[],
  options: RunOptions = {},
): string {
  return execFileSync(command, args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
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

function availablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close();
        reject(new Error('Unable to select an available server port'));
        return;
      }
      const port = address.port;
      server.close((error) => {
        if (error === undefined) {
          resolve(port);
        } else {
          reject(error);
        }
      });
    });
  });
}

function waitForOutput(
  child: ChildProcessWithPipedOutput,
  expected: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => {
      reject(new Error(`Generated server did not start:\n${output}`));
    }, 30_000);
    const capture = (chunk: Buffer | string): void => {
      output += chunk.toString();
      if (output.includes(expected)) {
        clearTimeout(timer);
        child.stdout.off('data', capture);
        child.stderr.off('data', capture);
        resolve();
      }
    };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(
        `Generated server exited before startup (code ${String(code)}, ` +
          `signal ${String(signal)}):\n${output}`,
      ));
    });
  });
}

function waitForExit(
  child: ChildProcessWithPipedOutput,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Generated server did not stop after SIGTERM'));
    }, 30_000);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

async function verifyServerLifecycle(directory: string): Promise<void> {
  const port = await availablePort();
  const child = spawn(process.execPath, ['dist/server.js'], {
    cwd: directory,
    env: {
      ...process.env,
      APP_CONNECTION_STRING: path.join(directory, '.data/app.db'),
      APP_CONNECTION_TYPE: 'sqlite',
      HMAC_VERIFY: 'false',
      MOCK_OUTBOUND: 'true',
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForOutput(child, 'Fastify server listening');
    child.kill('SIGTERM');
    const { code, signal } = await waitForExit(child);
    if (code !== 0 || signal !== null) {
      throw new Error(
        `Generated server failed to stop cleanly (code ${String(code)}, ` +
          `signal ${String(signal)})`,
      );
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
  }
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
    '--template',
    'blank',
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

  run(process.execPath, [
    path.join(initializerRoot, 'package/dist/index.js'),
    generatedExampleRoot,
    '--name',
    '@example/bridgekit-learning',
    '--display-name',
    'Example Bridgekit Learning',
    '--template',
    'example',
    '--no-install',
  ]);

  const generatedExampleManifest = parseJson<{
    name: string;
    description: string;
    dependencies?: Record<string, string>;
    scripts?: Record<string, string>;
  }>(
    readFileSync(
      path.join(generatedExampleRoot, 'package.json'),
      'utf8',
    ),
  );
  if (
    generatedExampleManifest.name !== '@example/bridgekit-learning'
    || generatedExampleManifest.description !== 'Example Bridgekit Learning'
  ) {
    throw new Error('Packed initializer did not substitute Example identity');
  }
  for (const dependency of [
    '@niceandjunky/bridgekit-engine',
    '@niceandjunky/bridgekit-baseline',
  ]) {
    if (
      generatedExampleManifest.dependencies?.[dependency] !== coordinatedVersion
    ) {
      throw new Error(
        `Generated Example dependency ${dependency} is not pinned to ` +
          coordinatedVersion,
      );
    }
  }
  if (
    generatedExampleManifest.dependencies?.[
      '@niceandjunky/bridgekit-example'
    ] !== undefined
  ) {
    throw new Error('Generated Example retained a private dependency');
  }
  if (!generatedExampleManifest.scripts?.sync?.includes(
    'dist/cli/bootstrap.js',
  )) {
    throw new Error('Generated Example is missing the Sync CLI');
  }
  if (!readFileSync(
    path.join(generatedExampleRoot, '.env.example'),
    'utf8',
  ).match(/^MOCK_OUTBOUND=true$/mu)) {
    throw new Error('Generated Example did not default to Mock Outbound Mode');
  }

  run('npm', [
    'install',
    archives[0]!,
    archives[1]!,
    '--no-audit',
    '--no-fund',
  ], {
    cwd: generatedExampleRoot,
    timeout: 300_000,
  });
  run('npm', ['run', 'verify'], {
    cwd: generatedExampleRoot,
    env: {
      ...process.env,
      MOCK_OUTBOUND: 'true',
    },
    timeout: 300_000,
  });
  await verifyServerLifecycle(generatedExampleRoot);

  process.stdout.write('Bridgekit package smoke passed.\n');
} finally {
  rmSync(temporaryRoot, { force: true, recursive: true });
}
