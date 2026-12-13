// SPDX-License-Identifier: Apache-2.0
import {
  execFileSync,
  spawn,
  type ChildProcessByStdio,
} from 'node:child_process';
import type { Readable } from 'node:stream';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import Database from 'better-sqlite3';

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
const externalRoot = path.join(temporaryRoot, 'external');
const generatedRoot = path.join(temporaryRoot, 'generated-project');
const generatedExampleRoot = path.join(
  temporaryRoot,
  'generated-example-project',
);
const coordinatedVersion = parseJson<{ version: string }>(
  readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'),
).version;
const packageSource = process.env.BRIDGEKIT_PACKAGE_SOURCE ?? 'local';
if (packageSource !== 'local' && packageSource !== 'registry') {
  throw new Error(
    `Unsupported BRIDGEKIT_PACKAGE_SOURCE: ${packageSource}`,
  );
}
const releaseVersion = process.env.BRIDGEKIT_PACKAGE_VERSION;
if (
  packageSource === 'registry'
  && releaseVersion !== coordinatedVersion
) {
  throw new Error(
    'BRIDGEKIT_PACKAGE_VERSION must exactly match the coordinated version ' +
      `for registry smoke tests: ${releaseVersion ?? '<missing>'}`,
  );
}
const expectedRuntimeDependencies = [
  '@niceandjunky/bridgekit-baseline',
  '@niceandjunky/bridgekit-engine',
] as const;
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

function verifyInitializerArchive(archive: string): void {
  const reviewedDistFiles = [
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
  ];
  const packedPaths = run('tar', ['-tzf', archive])
    .split('\n')
    .filter((entry) => entry.length > 0 && !entry.endsWith('/'))
    .map((entry) => entry.replace(/^package\//u, ''));
  const unexpected = packedPaths.filter((packedPath) =>
    ![
      'LICENSE',
      'NOTICE',
      'README.md',
      'package.json',
      ...reviewedDistFiles,
    ].includes(packedPath)
    && !/^templates\/(?:blank|example)\//u.test(packedPath),
  );
  if (unexpected.length > 0) {
    throw new Error(
      `Initializer archive contains unreviewed files: ${unexpected.join(', ')}`,
    );
  }
  for (const required of [
    'dist/index.js',
    'templates/blank/package.json',
    'templates/example/package.json',
  ]) {
    if (!packedPaths.includes(required)) {
      throw new Error(`Initializer archive is missing ${required}`);
    }
  }
  if (packedPaths.some((packedPath) =>
    packedPath.startsWith('templates/')
    && (
      /(?:^|\/)(?:dist|node_modules|coverage|\.cache)(?:\/|$)/u.test(packedPath)
      || /(?:^|\/)\.env$/u.test(packedPath)
      || /(?:^|\/)(?:\.git|\.npmrc)(?:\/|$)/u.test(packedPath)
      || /\.(?:db|sqlite|pem|key)(?:-[a-z]+)?$/u.test(packedPath)
    ),
  )) {
    throw new Error('Initializer templates contain generated or private files');
  }
}

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T;
}

interface GeneratedManifest {
  name: string;
  description: string;
  dependencies?: Record<string, string>;
  scripts?: Record<string, string>;
}

function runInitializer(
  packageReference: string,
  directory: string,
  template: 'blank' | 'example',
  packageName: string,
  displayName: string,
): void {
  const args = [
    'exec',
    '--yes',
    ...(packageSource === 'local' ? ['--offline'] : []),
    `--package=${packageReference}`,
    '--',
    'create-bridgekit-project',
    directory,
    '--template',
    template,
    '--name',
    packageName,
    '--display-name',
    displayName,
    '--no-install',
  ];
  run('npm', args, {
    cwd: externalRoot,
    env: {
      ...process.env,
      npm_config_audit: 'false',
      npm_config_fund: 'false',
    },
    timeout: 300_000,
  });
}

function readManifest(directory: string): GeneratedManifest {
  return parseJson<GeneratedManifest>(
    readFileSync(path.join(directory, 'package.json'), 'utf8'),
  );
}

function verifyGeneratedManifest(
  directory: string,
  packageName: string,
  displayName: string,
): void {
  const manifest = readManifest(directory);
  if (
    manifest.name !== packageName
    || manifest.description !== displayName
  ) {
    throw new Error(
      `Packed initializer did not substitute project identity in ${directory}`,
    );
  }
  for (const dependency of expectedRuntimeDependencies) {
    if (manifest.dependencies?.[dependency] !== coordinatedVersion) {
      throw new Error(
        `Generated dependency ${dependency} is not pinned to ` +
          `${coordinatedVersion} in ${directory}`,
      );
    }
  }
  if (
    manifest.dependencies?.[
      '@niceandjunky/bridgekit-example'
    ] !== undefined
  ) {
    throw new Error(`Generated project retained a private dependency in ${directory}`);
  }
}

function installGeneratedProject(
  directory: string,
  runtimePackages: readonly string[],
): void {
  const manifestPath = path.join(directory, 'package.json');
  const manifest = readFileSync(manifestPath, 'utf8');
  try {
    run('npm', [
      'install',
      ...runtimePackages,
      '--package-lock=true',
      '--no-audit',
      '--no-fund',
    ], {
      cwd: directory,
      timeout: 300_000,
    });
  } finally {
    writeFileSync(manifestPath, manifest);
  }
  if (!existsSync(path.join(directory, 'package-lock.json'))) {
    throw new Error(`Generated project did not create a lockfile: ${directory}`);
  }
  restoreLockfileManifestRoot(directory);
  verifyLockfile(directory);
}

function verifyGeneratedProject(
  directory: string,
  packageName: string,
  displayName: string,
  template: 'blank' | 'example',
  runtimePackages: readonly string[],
): void {
  verifyGeneratedManifest(directory, packageName, displayName);
  verifySupportedImports(directory);
  const gitignore = readFileSync(path.join(directory, '.gitignore'), 'utf8');
  if (!gitignore.includes('node_modules/')) {
    throw new Error('Packed initializer did not restore the generated gitignore');
  }
  const envExample = readFileSync(
    path.join(directory, '.env.example'),
    'utf8',
  );
  if (template === 'example' && !/^MOCK_OUTBOUND=true$/mu.test(envExample)) {
    throw new Error('Generated Example did not default to Mock Outbound Mode');
  }
  installGeneratedProject(directory, runtimePackages);
  verifyGeneratedManifest(directory, packageName, displayName);
  const manifest = readManifest(directory);
  if (
    template === 'example'
    && !manifest.scripts?.sync?.includes('dist/cli/bootstrap.js')
  ) {
    throw new Error('Generated Example is missing the Sync CLI');
  }
  run('npm', ['run', 'verify'], {
    cwd: directory,
    env: {
      ...process.env,
      MOCK_OUTBOUND: 'true',
    },
    timeout: 300_000,
  });
}

function verifyLockfile(directory: string): void {
  const manifest = readManifest(directory);
  const lockfile = parseJson<{
    name?: string;
    packages?: Record<string, {
      name?: string;
      dependencies?: Record<string, string>;
      version?: string;
    }>;
  }>(
    readFileSync(path.join(directory, 'package-lock.json'), 'utf8'),
  );
  const lockedRoot = lockfile.packages?.[''];
  if (
    lockfile.name !== manifest.name
    || lockedRoot?.name !== manifest.name
  ) {
    throw new Error(`Generated lockfile is not rooted at ${manifest.name}`);
  }
  for (const dependency of expectedRuntimeDependencies) {
    if (lockedRoot.dependencies?.[dependency] !== coordinatedVersion) {
      throw new Error(
        `Generated lockfile root does not pin ${dependency} to ` +
          coordinatedVersion,
      );
    }
    const lockedPackage = lockfile.packages?.[
      `node_modules/${dependency}`
    ];
    if (lockedPackage?.version !== coordinatedVersion) {
      throw new Error(
        `Generated lockfile does not resolve ${dependency} to ` +
          coordinatedVersion,
      );
    }
  }
}

function restoreLockfileManifestRoot(directory: string): void {
  const manifest = readManifest(directory);
  const lockfilePath = path.join(directory, 'package-lock.json');
  const lockfile = parseJson<{
    packages: Record<string, {
      dependencies?: Record<string, string>;
      [key: string]: unknown;
    }>;
    [key: string]: unknown;
  }>(
    readFileSync(lockfilePath, 'utf8'),
  );
  const lockedRoot = lockfile.packages[''];
  if (lockedRoot === undefined) {
    throw new Error(`Generated lockfile is missing its root package: ${directory}`);
  }
  lockedRoot.dependencies = {
    ...manifest.dependencies,
  };
  writeFileSync(lockfilePath, `${JSON.stringify(lockfile, null, 2)}\n`);
}

function verifySupportedImports(directory: string): void {
  const sourceFiles = projectSourceFiles(directory);
  for (const sourceFile of sourceFiles) {
    const source = readFileSync(sourceFile, 'utf8');
    const imports = [...source.matchAll(
      /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)['"]([^'"]+)['"]/gu,
    )]
      .map((match) => match[1]);
    for (const specifier of imports) {
      if (
        specifier === undefined
        || !specifier.startsWith('@niceandjunky/bridgekit')
      ) {
        continue;
      }
      if (
        specifier !== '@niceandjunky/bridgekit-engine'
        && specifier !== '@niceandjunky/bridgekit-baseline'
      ) {
        throw new Error(
          `Generated source used unsupported Bridgekit import ${specifier} ` +
            `in ${path.relative(directory, sourceFile)}`,
        );
      }
    }
    if (
      /\b(?:EntityPersistenceDatabase|createEntityPersistenceContribution|emptyEntityPersistenceContribution|runEntityPersistenceMigrations)\b/u
        .test(source)
    ) {
      throw new Error(
        `Generated source retained a synchronous APP persistence callback in ` +
          path.relative(directory, sourceFile),
      );
    }
  }
}

function projectSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (
      entry.isDirectory()
      && ['dist', 'node_modules', 'coverage'].includes(entry.name)
    ) {
      return [];
    }
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return projectSourceFiles(entryPath);
    }
    return entry.isFile() && /\.(?:[cm]?js|tsx?)$/u.test(entry.name)
      ? [entryPath]
      : [];
  });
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

interface ServerLifecycleOptions {
  environment?: NodeJS.ProcessEnv;
  onStarted?(port: number): Promise<void>;
}

async function verifyServerLifecycle(
  directory: string,
  options: ServerLifecycleOptions = {},
): Promise<void> {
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
      PROCESSING_INTERVAL_SECONDS: '1',
      ...options.environment,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForOutput(child, 'Fastify server listening');
    await options.onStarted?.(port);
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

interface TarSmokeRow {
  triggerStatus: string;
  actionStatus: string;
  operation: string;
  resultStatus: string;
  httpStatus: number;
  resultMessage: string | null;
}

async function verifyExampleBehavior(directory: string): Promise<void> {
  await verifyServerLifecycle(directory, {
    environment: {
      LEARNING_CONNECTION_TYPE: 'api',
      LEARNING_API_URL: 'https://learning.package-smoke.invalid/api',
      LEARNING_API_TOKEN: 'package-smoke-only',
    },
    onStarted: async (port) => {
      const response = await fetch(
        `http://127.0.0.1:${port}/webhooks/hr/new-employee-joins`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            specversion: '1.0',
            type: 'com.example.hr.employee.joined',
            source: 'package-smoke',
            id: 'package-smoke-employee-joined',
            data: {
              id: 343,
              employeeId: 'SMOKE-343',
              firstName: 'Package',
              lastName: 'Smoke',
              email: 'package-smoke@example.test',
            },
          }),
        },
      );
      const body = await response.json() as {
        accepted?: boolean;
        transactionId?: string;
      };
      if (
        response.status !== 202
        || body.accepted !== true
        || body.transactionId === undefined
      ) {
        throw new Error(
          `Generated webhook was not accepted: ${response.status} ` +
            `${JSON.stringify(body)}`,
        );
      }
      await verifyTarLifecycle(
        path.join(directory, '.data/app.db'),
        body.transactionId,
      );
    },
  });
  verifySyncBootstrap(directory);
}

async function verifyTarLifecycle(
  databasePath: string,
  transactionId: string,
): Promise<void> {
  const database = new Database(databasePath, {
    fileMustExist: true,
    readonly: true,
  });
  try {
    const statement = database.prepare(`
      SELECT
        triggers.status AS triggerStatus,
        actions.status AS actionStatus,
        actions.operation AS operation,
        results.status AS resultStatus,
        results.http_status AS httpStatus,
        results.message AS resultMessage
      FROM triggers
      JOIN actions ON actions.transaction_id = triggers.id
      JOIN results ON
        results.transaction_id = actions.transaction_id
        AND results.action_index = actions.action_index
      WHERE triggers.id = ?
      ORDER BY results.created_at DESC
      LIMIT 1
    `);
    let lastState: TarSmokeRow | undefined;
    for (let attempt = 0; attempt < 300; attempt += 1) {
      lastState = statement.get(transactionId) as TarSmokeRow | undefined;
      if (
        lastState?.triggerStatus === 'processed'
        && lastState.actionStatus === 'SUCCESS'
        && lastState.operation === 'learning.createEmployee'
        && lastState.resultStatus === 'SUCCESS'
        && lastState.httpStatus === 200
      ) {
        return;
      }
      await delay(100);
    }
    throw new Error(
      `Generated TAR lifecycle did not complete for ${transactionId}: ` +
        JSON.stringify(lastState ?? null),
    );
  } finally {
    database.close();
  }
}

function verifySyncBootstrap(directory: string): void {
  const environment = generatedEnvironment(directory);
  const inspect = runSyncCommand(directory, environment, [
    'schedule',
    'inspect',
    '--process',
    'hr-employees-learning',
    '--json',
  ]);
  if (inspect.ok !== true) {
    throw new Error('Generated schedule inspect did not succeed');
  }
  const status = runSyncCommand(directory, environment, [
    'bootstrap',
    'status',
    '--process',
    'hr-employees-learning',
    '--json',
  ]);
  if (status.ok !== true) {
    throw new Error('Generated Bootstrap status did not succeed');
  }
  const start = runSyncCommand(directory, environment, [
    'bootstrap',
    'start',
    '--process',
    'hr-employees-learning',
    '--json',
  ]);
  if (
    start.ok !== true
    || (start.result as { phase?: string } | undefined)?.phase
      !== 'BOOTSTRAPPING'
  ) {
    throw new Error(
      `Generated Bootstrap did not enter BOOTSTRAPPING: ${JSON.stringify(start)}`,
    );
  }
}

function generatedEnvironment(directory: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    APP_CONNECTION_TYPE: 'sqlite',
    APP_CONNECTION_STRING: path.join(directory, '.data/app.db'),
    HMAC_VERIFY: 'false',
    MOCK_OUTBOUND: 'true',
  };
}

function runSyncCommand(
  directory: string,
  environment: NodeJS.ProcessEnv,
  arguments_: readonly string[],
): { ok?: boolean; result?: unknown } {
  const output = run(
    'npm',
    ['run', '--silent', 'sync', '--', ...arguments_],
    {
      cwd: directory,
      env: environment,
      timeout: 60_000,
    },
  );
  return parseJson<{ ok?: boolean; result?: unknown }>(output.trim());
}

try {
  let enginePackage: string;
  let baselinePackage: string;
  let initializerPackage: string;
  if (packageSource === 'registry') {
    enginePackage =
      `@niceandjunky/bridgekit-engine@${releaseVersion}`;
    baselinePackage =
      `@niceandjunky/bridgekit-baseline@${releaseVersion}`;
    initializerPackage =
      `@niceandjunky/create-bridgekit-project@${releaseVersion}`;
  } else {
    enginePackage = packPackage('@niceandjunky/bridgekit-engine');
    baselinePackage = packPackage('@niceandjunky/bridgekit-baseline');
    initializerPackage = packPackage(
      '@niceandjunky/create-bridgekit-project',
    );
    verifyInitializerArchive(initializerPackage);
  }
  const runtimePackages = [
    enginePackage,
    baselinePackage,
  ] as const;

  mkdirSync(externalRoot, { recursive: true });
  runInitializer(
    initializerPackage,
    generatedRoot,
    'blank',
    '@example/bridgekit-blank',
    'Example Bridgekit Blank',
  );
  runInitializer(
    initializerPackage,
    generatedExampleRoot,
    'example',
    '@example/bridgekit-learning',
    'Example Bridgekit Learning',
  );

  cpSync(
    path.join(repositoryRoot, 'tests/package-smoke'),
    consumerRoot,
    { recursive: true },
  );
  run('npm', [
    'install',
    ...runtimePackages,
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
  if (
    JSON.stringify(directDependencies)
    !== JSON.stringify([...expectedRuntimeDependencies])
  ) {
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

  verifyGeneratedProject(
    generatedRoot,
    '@example/bridgekit-blank',
    'Example Bridgekit Blank',
    'blank',
    runtimePackages,
  );
  await verifyServerLifecycle(generatedRoot);

  verifyGeneratedProject(
    generatedExampleRoot,
    '@example/bridgekit-learning',
    'Example Bridgekit Learning',
    'example',
    runtimePackages,
  );
  await verifyExampleBehavior(generatedExampleRoot);

  process.stdout.write('Bridgekit package smoke passed.\n');
} finally {
  rmSync(temporaryRoot, { force: true, recursive: true });
}
