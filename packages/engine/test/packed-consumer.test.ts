// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const repositoryRoot = path.resolve(packageRoot, '../..');
const temporaryRoot = mkdtempSync(
  path.join(tmpdir(), 'bridgekit-engine-consumer-'),
);
const packageVersion = (
  JSON.parse(readFileSync(
    path.join(packageRoot, 'package.json'),
    'utf8',
  )) as { version: string }
).version;
const packageArchive = path.join(
  temporaryRoot,
  `niceandjunky-bridgekit-engine-${packageVersion}.tgz`,
);
const publicRuntimeExports = [
  'ActionDeliveryDriverRegistry',
  'ActionOperationContractError',
  'ActionOperationRegistry',
  'AppClientError',
  'Engine',
  'EntityPersistenceRegistry',
  'ProcessReactionRegistry',
  'SyncBootstrapInspectionError',
  'SyncBootstrapOperatorService',
  'SyncScheduleOperatorService',
  'SyncPersistenceCommandError',
  'canonicalEntityDefinitionSchema',
  'canonicalFieldSchema',
  'canonicalScalarTypes',
  'compareSourceVersions',
  'createActionDeliveryDriverRegistry',
  'createContractRegistry',
  'createEngine',
  'createEntityPersistenceContribution',
  'defineCanonicalEntity',
  'defineEngineConfiguration',
  'defineHostContribution',
  'defineIntegrationDefinition',
  'defineMappingTransform',
  'defineSyncPersistenceContribution',
  'defineSystem',
  'defineSystemEntityContract',
  'emptyEntityPersistenceContribution',
  'getEntityPersistenceContribution',
  'mappingTransformDefinitionSchema',
  'mergeEntityPersistenceContributions',
  'normalisationPolicies',
  'openSyncPersistence',
  'parseObservationMetadata',
  'registerActionOperationContributions',
  'requireSyncBootstrapOperatorResult',
  'registerProcessReactionContributions',
  'runEntityPersistenceMigrations',
  'serializableActionOperationContractSchema',
  'sourceVersionFromObservation',
  'syncRecurrenceSchema',
  'syncScheduleDefinitionSchema',
  'systemConnectionAvailabilitySchema',
  'systemConnectionsSchema',
  'systemDefinitionSchema',
  'systemEntityContractSchema',
  'validateEngineConfiguration',
  'validateEngineConnectionReferences',
  'validateHostContribution',
  'validateHostDriverContributions',
];

beforeAll(() => {
  execFileSync('npm', [
    'pack',
    '--workspace',
    '@niceandjunky/bridgekit-engine',
    '--pack-destination',
    temporaryRoot,
    '--json',
  ], {
    cwd: repositoryRoot,
    env: {
      ...process.env,
      npm_config_dry_run: 'false',
    },
    stdio: 'pipe',
    timeout: 60_000,
  });

  const consumerRoot = path.join(temporaryRoot, 'consumer');
  execFileSync('npm', [
    'init',
    '--yes',
  ], {
    cwd: temporaryRoot,
    stdio: 'pipe',
    timeout: 180_000,
  });
  writeFileSync(path.join(temporaryRoot, 'package.json'), JSON.stringify({
    name: 'bridgekit-engine-consumer',
    private: true,
    type: 'module',
  }));
  execFileSync('npm', [
    'install',
    packageArchive,
    '--no-audit',
    '--no-fund',
  ], {
    cwd: temporaryRoot,
    env: {
      ...process.env,
      npm_config_dry_run: 'false',
    },
    stdio: 'pipe',
    timeout: 180_000,
  });

  writeFileSync(path.join(temporaryRoot, 'consumer.ts'), `
    import {
      defineEngineConfiguration,
      defineHostContribution,
      requireSyncBootstrapOperatorResult,
      createEngine,
      type EngineConfigurationInput,
      type SyncBootstrapOperatorCommand,
    } from '@niceandjunky/bridgekit-engine';

    const contribution = defineHostContribution({
      systems: [{
        name: 'orders',
        label: 'Orders',
        role: 'source',
      }],
    });
    const command = {
      kind: 'STATUS',
      processName: 'orders-to-fulfillment',
    } satisfies SyncBootstrapOperatorCommand;
    const operatorValue = requireSyncBootstrapOperatorResult({
      ok: true,
      result: command.processName,
    });
    if (operatorValue !== 'orders-to-fulfillment') {
      throw new Error('Bootstrap operator result unwrap failed');
    }

    const input: EngineConfigurationInput = {
      policy: {
        role: 'http',
        processingIntervalSeconds: 5,
        triggerProcessingMaxAttempts: 4,
        actionDeliveryMaxAttempts: 6,
        stuckThresholdSeconds: 300,
        cleanupIntervalSeconds: 60,
        retentionDays: 30,
        syncLogRetentionDays: 7,
        mockOutbound: false,
      },
      appDatabase: {
        type: 'sqlite',
        connectionString: ':memory:',
      },
      systemConnections: {},
      integration: {
        systems: contribution.systems,
      },
    };

    const configuration = defineEngineConfiguration(input);
    const engine = createEngine(configuration, {
      host: '127.0.0.1',
      port: 0,
    });
    await engine.start();
    await engine.stop();
    console.log(configuration.integration.systems[0]?.name);
  `);
  writeFileSync(path.join(temporaryRoot, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      strict: true,
      skipLibCheck: true,
      outDir: consumerRoot,
      target: 'ES2023',
    },
    include: ['consumer.ts'],
  }));
}, 180_000);

afterAll(() => {
  rmSync(temporaryRoot, { force: true, recursive: true });
});

describe('packed Engine package', () => {
  it('publishes only the built public surface and license assets', () => {
    const entries = execFileSync('tar', [
      '-tzf',
      packageArchive,
    ], {
      encoding: 'utf8',
      timeout: 60_000,
    })
      .trim()
      .split('\n');

    expect(entries).toEqual(expect.arrayContaining([
      'package/dist/index.js',
      'package/dist/index.d.ts',
      'package/dist/index.js.map',
      'package/LICENSE',
      'package/NOTICE',
      'package/README.md',
    ]));
    expect(entries.some((entry) => /(?:test|fixture)/i.test(entry))).toBe(false);
  }, 60_000);

  it('type-checks and runs a clean consumer through the package root', () => {
    execFileSync(process.execPath, [
      path.join(repositoryRoot, 'node_modules/typescript/bin/tsc'),
      '--project',
      path.join(temporaryRoot, 'tsconfig.json'),
    ], {
      cwd: temporaryRoot,
      stdio: 'pipe',
      timeout: 60_000,
    });

    const output = execFileSync(process.execPath, [
      path.join(temporaryRoot, 'consumer', 'consumer.js'),
    ], {
      cwd: temporaryRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
    });

    expect(output.trim().split('\n').at(-1)).toBe('orders');
  }, 60_000);

  it('documents the package root as the only import path', () => {
    const readme = readFileSync(
      path.join(packageRoot, 'README.md'),
      'utf8',
    );

    expect(readme).toContain('@niceandjunky/bridgekit-engine');
    expect(readme).not.toMatch(/@niceandjunky\/bridgekit-engine\/.+/);
  });

  it('matches the documented runtime export allowlist', () => {
    const modulePath = path.join(temporaryRoot, 'public-exports.mjs');
    writeFileSync(modulePath, `
      import * as enginePublic from '@niceandjunky/bridgekit-engine';
      console.log(JSON.stringify(Object.keys(enginePublic).sort()));
    `);

    const output = execFileSync(process.execPath, [modulePath], {
      cwd: temporaryRoot,
      encoding: 'utf8',
      timeout: 60_000,
    });

    expect(JSON.parse(output) as unknown).toEqual(publicRuntimeExports.sort());
  });
});
