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
let temporaryRoot = '';
const packageVersion = (
  JSON.parse(readFileSync(
    path.join(packageRoot, 'package.json'),
    'utf8',
  )) as { version: string }
).version;
let packageArchive = '';
const publicRuntimeExports = [
  'ActionDeliveryDriverRegistry',
  'ActionOperationContractError',
  'ActionOperationRegistry',
  'AppClientError',
  'Engine',
  'EntityPersistenceRegistry',
  'FastifyBreeRuntimeHost',
  'ProcessReactionRegistry',
  'SyncBootstrapInspectionError',
  'SyncBootstrapOperatorService',
  'SyncPersistenceCommandError',
  'SyncPersistenceOperationError',
  'canonicalEntityDefinitionSchema',
  'canonicalFieldSchema',
  'canonicalScalarTypes',
  'compareSourceVersions',
  'createActionDeliveryDriverRegistry',
  'createAppPersistenceFacade',
  'createAsyncEntityPersistenceContribution',
  'createContractRegistry',
  'createEngine',
  'createLocalSyncBootstrapOperatorPersistenceGateway',
  'defineCanonicalEntity',
  'defineEngineConfiguration',
  'defineHostContribution',
  'defineIntegrationDefinition',
  'defineMappingTransform',
  'defineSyncPersistenceContribution',
  'defineSystem',
  'defineSystemEntityContract',
  'emptyAsyncEntityPersistenceContribution',
  'getEntityPersistenceContribution',
  'mappingTransformDefinitionSchema',
  'mergeEntityPersistenceContributions',
  'normalisationPolicies',
  'openReadOnlySyncBootstrapInspection',
  'openSyncPersistence',
  'parseObservationMetadata',
  'registerActionOperationContributions',
  'requireSyncBootstrapOperatorResult',
  'registerProcessReactionContributions',
  'runAsyncEntityPersistenceMigrations',
  'runInAsyncEntityPersistenceTransaction',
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
const removedSyncTypeExports = [
  'PollingSystemRegistration',
  'PollingEntityRegistration',
  'ReconciliationMappingUpdate',
  'ReconciliationDesiredProjection',
  'SyncBootstrapOutcome',
  'SyncBootstrapCounts',
  'SyncBootstrapReviewDecision',
  'SyncBootstrapReviewContext',
  'SyncBootstrapPairing',
  'SyncBootstrapDeliveryStatus',
  'SyncBootstrapActivationRecordResult',
  'TriggerProvenance',
  'RecordSyncBootstrapActivationInput',
  'SyncBootstrapRefreshInput',
  'StartSyncBootstrapCommand',
  'PersistedSyncBootstrapSnapshots',
  'SyncBootstrapInspectionRun',
  'SyncBootstrapActionCounts',
  'SyncBootstrapInspectionReviewCounts',
  'SyncBootstrapInspectionReviewCase',
  'SyncBootstrapInspectionSchedule',
  'BeginSyncBootstrapInput',
  'AcquirePollingInput',
  'SyncPersistenceContributionKind',
  'SyncPersistenceContributionOutcome',
  'SyncPersistenceContributionPlan',
  'SyncPersistenceContributionRegistration',
  'SyncPersistenceContributionPlanIterator',
  'SyncPersistenceContributionExecution',
  'SyncPersistenceContributionDefinition',
  'SyncPersistenceCommandErrorCode',
  'SyncPersistenceBootstrapInspection',
  'AcceptSyncBootstrapProposalsInput',
  'SyncBootstrapProposalAcceptanceCounts',
  'SyncBootstrapProposalAcceptanceResult',
  'InspectSyncBootstrapInput',
  'RequestManualSyncRunInput',
  'AcceptedManualSyncRunRequest',
  'RejectedManualSyncRunRequest',
  'InspectSyncScheduleInput',
  'EnableSyncScheduleInput',
  'DisableSyncScheduleInput',
  'UpdateSyncScheduleRecurrenceInput',
  'SyncPersistenceOccurrenceResult',
  'SyncPersistencePollingResult',
  'SyncProcessContributionEvidence',
  'ReconciliationContributionEvidence',
  'SyncPersistenceAbsentProjection',
  'SyncPersistenceFinalizedAbsenceResult',
  'SyncTriggerDesireEffect',
  'CompleteSyncTriggerProcessingInput',
  'SyncBootstrapActivationContributionContext',
  'SyncPersistenceBootstrapRefreshInspection',
];

beforeAll(() => {
  temporaryRoot = mkdtempSync(
    path.join(tmpdir(), 'bridgekit-engine-consumer-'),
  );
  packageArchive = path.join(
    temporaryRoot,
    `niceandjunky-bridgekit-engine-${packageVersion}.tgz`,
  );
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
      createLocalSyncBootstrapOperatorPersistenceGateway,
      openReadOnlySyncBootstrapInspection,
      requireSyncBootstrapOperatorResult,
      SyncBootstrapOperatorService,
      createContractRegistry,
      createAsyncEntityPersistenceContribution,
      createEngine,
      Engine,
      FastifyBreeRuntimeHost,
      type AsyncAppPersistenceSession,
      type AsyncEntityPersistenceDatabase,
      type AsyncSyncPersistenceConnection,
      type EngineConfigurationInput,
      type SyncBootstrapApproveAllCommand,
      type SyncBootstrapOperatorCommand,
      type SyncBootstrapProposalAcceptance,
      type SyncPersistenceModule,
    } from '@niceandjunky/bridgekit-engine';
    // @ts-expect-error Removed with the method-specific operator contract.
    import type { SyncBootstrapCommandOptions } from
      '@niceandjunky/bridgekit-engine';
    // @ts-expect-error Removed with the method-specific operator contract.
    import type { SyncBootstrapInspectionOptions } from
      '@niceandjunky/bridgekit-engine';
    // @ts-expect-error The schedule operator facade is no longer public.
    import { SyncScheduleOperatorService } from
      '@niceandjunky/bridgekit-engine';
    // @ts-expect-error Sync claim completion is Engine-internal.
    import type { CompleteSyncClaimCommand } from
      '@niceandjunky/bridgekit-engine';
    // @ts-expect-error Sync phase transitions are Engine-internal.
    import type { SetSyncProcessPhaseCommand } from
      '@niceandjunky/bridgekit-engine';
    // @ts-expect-error The synchronous entity persistence callback is private.
    import type { EntityPersistenceDatabase } from
      '@niceandjunky/bridgekit-engine';
    // @ts-expect-error The legacy synchronous contribution factory is removed.
    import { createEntityPersistenceContribution } from
      '@niceandjunky/bridgekit-engine';
    // @ts-expect-error The legacy synchronous migration runner is removed.
    import { runEntityPersistenceMigrations } from
      '@niceandjunky/bridgekit-engine';
    // @ts-expect-error The synchronous APP persistence compatibility opener is removed.
    import { initializeAppPersistence } from
      '@niceandjunky/bridgekit-engine';
    // @ts-expect-error Private Sync storage selection is not a package export.
    import { getSelectedSyncStorageCapabilities } from
      '@niceandjunky/bridgekit-engine';
    // @ts-expect-error The obsolete internal schedule contract is private.
    import type { InternalSyncSchedulePersistence } from
      '@niceandjunky/bridgekit-engine';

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
    const operatorPersistence = {
      inspectBootstrap: () => ({
        revision: 'revision-1',
        bootstrapRunId: 'run-1',
        processName: 'orders-to-fulfillment',
        phase: 'AWAITING_REVIEW',
        syncRunId: 'sync-1',
        startedAt: '2026-01-10 01:00:00',
        completedAt: undefined,
        errorMessage: undefined,
        sourceSystemId: 'orders',
        targetSystemId: 'fulfillment',
        sourceSnapshotId: 'source-1',
        targetSnapshotId: 'target-1',
        reviewCounts: { current: 0, open: 0, resolved: 0 },
        cases: [],
        schedule: {
          registered: true,
          enabled: true,
          nextDueAt: undefined,
          wasEnabledBeforeBootstrap: true,
        },
      }),
      executeBootstrapOperatorCommand: (command) => {
        if (command.kind !== 'APPROVE_ALL') {
          throw new Error('not used');
        }
        return {
          kind: 'APPROVE_ALL',
          inspection: {
            revision: 'revision-2',
            bootstrapRunId: 'run-1',
            processName: 'orders-to-fulfillment',
            phase: 'AWAITING_REVIEW',
            syncRunId: 'sync-1',
            startedAt: '2026-01-10 01:00:00',
            completedAt: undefined,
            errorMessage: undefined,
            sourceSystemId: 'orders',
            targetSystemId: 'fulfillment',
            sourceSnapshotId: 'source-1',
            targetSnapshotId: 'target-1',
            reviewCounts: { current: 0, open: 0, resolved: 0 },
            cases: [],
            schedule: {
              registered: true,
              enabled: true,
              nextDueAt: undefined,
              wasEnabledBeforeBootstrap: true,
            },
            reviewer: 'operator@example.test',
            reason: 'accept the definite proposals',
            acceptedAt: '2026-01-10T01:05:00.000Z',
            acceptedProposalGroupCount: 0,
            acceptedCounts: {
              autoMatches: 0,
              plannedCreates: 0,
              oneCandidateMappings: 0,
              unmanaged: 0,
            },
            userDecidedSkipCount: 0,
            ambiguousSkipCount: 0,
          },
        };
      },
    } satisfies Parameters<
      typeof createLocalSyncBootstrapOperatorPersistenceGateway
    >[0];
    const operator = new SyncBootstrapOperatorService(
      createLocalSyncBootstrapOperatorPersistenceGateway(operatorPersistence),
    );
    type Equal<Left, Right> =
      (<Value>() => Value extends Left ? 1 : 2) extends
        (<Value>() => Value extends Right ? 1 : 2)
        ? true
        : false;
    type Assert<Condition extends true> = Condition;
    type SyncCallbackPersistenceIsFocused = Assert<Equal<
      keyof AsyncSyncPersistenceConnection,
      'sync'
    >>;
    type SyncBootstrapOperatorContractIsUnified = Assert<
      Equal<keyof SyncBootstrapOperatorService, 'execute'>
    >;
    type SyncPersistenceLifecycleIsCohesive = Assert<Equal<
      Extract<
        keyof SyncPersistenceModule,
        'advanceSyncProcess' | 'completeSyncClaim'
      >,
      'advanceSyncProcess' | 'completeSyncClaim'
    >>;
    const syncBootstrapOperatorContractIsUnified:
      SyncBootstrapOperatorContractIsUnified = true;
    const syncCallbackPersistenceIsFocused:
      SyncCallbackPersistenceIsFocused = true;
    if (!syncBootstrapOperatorContractIsUnified) {
      throw new Error('Bootstrap operator contract is not unified');
    }
    if (!syncCallbackPersistenceIsFocused) {
      throw new Error('Sync callback persistence is not focused');
    }
    const syncPersistenceLifecycleIsCohesive:
      SyncPersistenceLifecycleIsCohesive = true;
    if (!syncPersistenceLifecycleIsCohesive) {
      throw new Error('Sync lifecycle port is not cohesive');
    }
    async function processFocusedSyncCallback(
      persistence: AsyncSyncPersistenceConnection,
    ): Promise<void> {
      await persistence.sync.getLatestBootstrapRun('orders-to-fulfillment');
      // @ts-expect-error Sync callbacks do not own APP Persistence close.
      persistence.close();
      // @ts-expect-error Sync callbacks do not own TAR Persistence.
      persistence.tar();
    }
    void processFocusedSyncCallback;
    const operatorValue = requireSyncBootstrapOperatorResult(
      await operator.execute(command),
    );
    if (operatorValue.bootstrapRunId !== 'run-1') {
      throw new Error('Bootstrap operator command failed');
    }
    const approveAllCommand = {
      kind: 'APPROVE_ALL',
      processName: 'orders-to-fulfillment',
      input: {
        expectedSourcePollingRunId: 'source-1',
        expectedTargetPollingRunId: 'target-1',
        reviewer: 'operator@example.test',
        reason: 'accept the definite proposals',
      },
    } satisfies SyncBootstrapApproveAllCommand;
    const approval: SyncBootstrapProposalAcceptance =
      requireSyncBootstrapOperatorResult(
        await operator.execute(approveAllCommand),
      );
    if (approval.acceptedProposalGroupCount !== 0) {
      throw new Error('Bootstrap bulk acceptance command failed');
    }
    const asyncEntityPersistence =
      createAsyncEntityPersistenceContribution({
        migrations: [{
          name: 'async-consumer-migration',
          apply: async (database: AsyncEntityPersistenceDatabase) => {
            await database.execute(
              'CREATE TABLE async_consumer_records (id TEXT PRIMARY KEY)',
            );
          },
        }],
      });
    if (asyncEntityPersistence.migrations.length !== 1) {
      throw new Error('Async entity persistence contribution is incomplete');
    }
    let inspectionClosed = false;
    const inspectionSession: AsyncAppPersistenceSession = {
      dialect: 'postgres',
      execute: async () => ({ rows: [], affectedRows: 0 }),
      transaction: async (operation) => operation(inspectionSession),
      health: async () => ({ dialect: 'postgres', healthy: true }),
      close: async () => {
        inspectionClosed = true;
      },
    };
    const inspectionRegistry = createContractRegistry({
      canonicalEntities: [],
      systems: contribution.systems,
      contracts: [],
      transforms: [],
    });
    let inspectionContributionsResolved = false;
    const inspection = await openReadOnlySyncBootstrapInspection({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      session: inspectionSession,
    }, inspectionRegistry, () => {
      inspectionContributionsResolved = true;
      return {};
    });
    const latestBootstrap = await inspection.getLatestBootstrapRun(
      'orders-to-fulfillment',
    );
    if (
      !inspectionContributionsResolved ||
      latestBootstrap !== undefined
    ) {
      throw new Error('Bootstrap inspection contract result is incomplete');
    }
    await inspection.close();
    if (!inspectionClosed) {
      throw new Error('Bootstrap inspection did not preserve close ownership');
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
    const runtimeHost = new FastifyBreeRuntimeHost({
      host: '127.0.0.1',
      port: 0,
    });
    const engine = createEngine(configuration, runtimeHost);
    // @ts-expect-error Engine identity is not directly constructible.
    new Engine();
    if (!(engine instanceof Engine)) {
      throw new Error('createEngine did not preserve the public Engine identity');
    }
    // @ts-expect-error Engine identity is not a Client Project extension point.
    class ConsumerEngine extends Engine {
      readonly configuration = configuration;
      start = async () => {};
      stop = async () => {};
      httpBaseUrl = () => 'http://127.0.0.1';
    }
    void ConsumerEngine;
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
    include: ['consumer.ts', 'removed-type-exports.ts'],
  }));
  writeFileSync(
    path.join(temporaryRoot, 'removed-type-exports.ts'),
    removedSyncTypeExports.map((name) =>
      `// @ts-expect-error ${name} is an Engine implementation detail.\n` +
      `import type { ${name} } from '@niceandjunky/bridgekit-engine';\n`
    ).join('\n'),
  );
}, 180_000);

afterAll(() => {
  if (temporaryRoot !== '') {
    rmSync(temporaryRoot, { force: true, recursive: true });
  }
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

  it('publishes the generic runtime host composition contract', () => {
    const declarations = readFileSync(
      path.join(
        temporaryRoot,
        'node_modules',
        '@niceandjunky',
        'bridgekit-engine',
        'dist',
        'index.d.ts',
      ),
      'utf8',
    );

    expect(declarations).toContain('declare abstract class Engine');
    expect(declarations).toContain('EngineRuntimeHost');
    expect(declarations).toContain('FastifyBreeRuntimeHost');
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
