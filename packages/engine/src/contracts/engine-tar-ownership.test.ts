// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  createAsyncEngineTar,
  type EngineTarStorage,
} from '../persistence/engine-tar.js';

const packageRoot = fileURLToPath(new URL('../..', import.meta.url));
const repositoryRoot = path.resolve(packageRoot, '../..');

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(entryPath);
    return entry.isFile() && entry.name.endsWith('.ts')
      && !entry.name.endsWith('.test.ts')
      ? [entryPath]
      : [];
  });
}

function recordingEngineTarStorage(calls: string[]): EngineTarStorage {
  return {
    loadTriggerStatus: () => undefined,
    listPendingTriggers: () => [],
    loadResult: () => undefined,
    logTrigger: () => {
      calls.push('logTrigger');
      return true;
    },
    logAction: () => {
      calls.push('logAction');
      return 'action-1';
    },
    listPendingActions: () => [],
    listActionStatuses: () => [],
    claimAction: () => false,
    loadAction: () => undefined,
    recordDeliveryAttempt: () => {
      calls.push('recordDeliveryAttempt');
    },
    logResult: () => {
      calls.push('logResult');
    },
    updateActionFromOutcome: () => {
      calls.push('updateActionFromOutcome');
    },
    updateActionStatus: () => {
      calls.push('updateActionStatus');
    },
    claimTrigger: () => false,
    updateTriggerStatus: () => {
      calls.push('updateTriggerStatus');
    },
    isActionEligibleForDelivery: () => true,
    updateDeliveryStatus: () => undefined,
    completeTriggerProcessing: () => undefined,
    claimWebhookDeduplication: () => true,
  };
}

describe('Engine TAR ownership', () => {
  it('delegates SQLite TAR mechanics to focused storage', () => {
    const storagePath = path.join(
      packageRoot,
      'src/persistence/sqlite-tar-storage.ts',
    );
    expect(existsSync(storagePath)).toBe(true);

    const persistence = readFileSync(path.join(
      packageRoot,
      'src/persistence/sqlite-sync-persistence-storage.ts',
    ), 'utf8');
    expect(persistence).toContain('createSqliteTarStorage');
    expect(persistence).toContain('this.tarStorage.tar');

    assertNoComposedTarLifecycle(storagePath);
  });

  it('keeps the SQLite entry module free of concrete persistence SQL', () => {
    const facadeSource = readFileSync(path.join(
      packageRoot,
      'src/persistence/sqlite-app-persistence.ts',
    ), 'utf8');
    expect(facadeSource).not.toMatch(
      /\b(?:SELECT|INSERT INTO|UPDATE|DELETE FROM)\b/u,
    );

    for (const relativePath of [
      'src/persistence/sqlite-schema.ts',
      'src/persistence/sqlite-tar-storage.ts',
      'src/persistence/sqlite-sync-storage.ts',
      'src/persistence/sqlite-sync-persistence-storage.ts',
      'src/persistence/sqlite-bootstrap-storage.ts',
    ]) {
      expect(readFileSync(
        path.join(packageRoot, relativePath),
        'utf8',
      )).toMatch(/\b(?:SELECT|INSERT INTO|UPDATE|DELETE FROM)\b/u);
    }
  });

  it('removes the legacy TAR forwarding boundary', () => {
    expect(existsSync(path.join(
      packageRoot,
      'src/webhooks/tar-logger.ts',
    ))).toBe(false);
    expect(existsSync(path.join(
      packageRoot,
      'src/webhooks/deduplication-engine.ts',
    ))).toBe(false);

    const persistenceContract = readFileSync(path.join(
      packageRoot,
      'src/persistence/app-persistence-contract.ts',
    ), 'utf8');
    expect(persistenceContract).not.toContain('acceptWebhookTrigger(');
    expect(persistenceContract).not.toContain('logActionSet(');
    expect(persistenceContract).not.toContain(
      'markActionDeliveryExhausted(',
    );
    expect(persistenceContract).not.toContain('isDuplicate(');
    expect(persistenceContract).not.toContain('cacheEvent(');

    const syncPersistenceContract = readFileSync(path.join(
      packageRoot,
      'src/contracts/sync-persistence.ts',
    ), 'utf8');
    expect(syncPersistenceContract).not.toContain(
      'RECORD_SYNC_ACTION_SET',
    );

    const engineTar = readFileSync(path.join(
      packageRoot,
      'src/persistence/engine-tar.ts',
    ), 'utf8');
    expect(engineTar).not.toContain('recordProcessedActionSetTar');
    expect(engineTar).not.toContain('ProcessedActionSetTarPersistence');
  });

  it('requires shared TAR policy to own lifecycle ordering', async () => {
    const calls: string[] = [];
    const tar = createAsyncEngineTar({
      transaction: (operation) =>
        operation(recordingEngineTarStorage(calls)),
    });

    await tar.recordWorkerFailure({
      transactionId: 'worker-failure-1',
      workerName: 'processing',
      message: 'worker stopped',
    });

    expect(calls).toEqual([
      'logTrigger',
      'logAction',
      'logResult',
      'updateActionStatus',
      'updateTriggerStatus',
    ]);

    for (const relativePath of [
      'src/persistence/sqlite-app-persistence.ts',
      'src/persistence/sqlite-sync-persistence-storage.ts',
      'src/persistence/sqlite-tar-repository.ts',
      'src/persistence/remote-app-persistence.ts',
      'src/persistence/remote-app-persistence-execution-contract.ts',
      'src/persistence/mysql-app-persistence-execution.ts',
      'src/persistence/postgres-app-persistence-execution.ts',
      'src/persistence/sqlite-tar-storage.ts',
    ]) {
      assertNoComposedTarLifecycle(
        path.join(packageRoot, relativePath),
      );
    }
  });

  it('prevents callers from composing the TAR lifecycle from storage primitives', () => {
    const callerRoots = [
      'src/webhooks',
      'src/workers',
      'src/engine-runtime.ts',
      path.join(repositoryRoot, 'src'),
      path.join(repositoryRoot, 'apps'),
    ];
    const lowLevelTarMutations = [
      /\.(?:tar\.)?(?:logTrigger|logAction|logResult)\(/u,
      /\.(?:tar\.)?(?:recordDeliveryAttempt|updateActionStatus)\(/u,
      /\.(?:tar\.)?(?:claimTrigger|claimAction|updateTriggerStatus)\(/u,
      /acceptWebhookTrigger\(/u,
      /new TARLogger\(/u,
      /\.(?:isDuplicate|cacheEvent)\(/u,
    ];

    assertSourceFilesReject(
      callerRoots,
      lowLevelTarMutations,
    );
  });

  it('keeps Dialect adapters free of shared lifecycle policy', () => {
    const dialectRoots = [
      'src/persistence/mysql-app-persistence-execution.ts',
      'src/persistence/postgres-app-persistence-execution.ts',
      'src/persistence/remote-app-persistence-execution-contract.ts',
      'src/persistence/remote-app-persistence.ts',
      'src/persistence/sqlite-app-persistence.ts',
      'src/persistence/sqlite-sync-persistence-storage.ts',
      'src/persistence/sqlite-tar-repository.ts',
      'src/persistence/sqlite-tar-storage.ts',
    ];
    const sharedLifecyclePolicy = [
      /logActionSet\(/u,
      /markActionDeliveryExhausted\(/u,
      /ACTION_DELIVERY_ATTEMPTS_EXHAUSTED/u,
      /PROCESSING_ATTEMPTS_EXHAUSTED/u,
      /MAPPING_PERSISTENCE: retry was interrupted/u,
      /AMBIGUOUS: Action Delivery was interrupted/u,
      /_WORKER: FAILED/u,
      /acceptWebhookTrigger\(/u,
    ];

    assertSourceFilesReject(dialectRoots, sharedLifecyclePolicy);
    for (const root of dialectRoots) {
      const rootPath = path.join(packageRoot, root);
      assertNoComposedTarLifecycle(rootPath);
    }
  });
});

describe('Engine remaining persistence ownership', () => {
  it('routes public APP Identity mutations through Engine Identity State', () => {
    assertAllFunctionsCall(
      'src/persistence/sqlite-session.ts',
      [
        ['replaceMapping', 'getAsyncEngineIdentityState'],
        ['archiveMapping', 'getAsyncEngineIdentityState'],
        ['archiveMappingByExternalId', 'getAsyncEngineIdentityState'],
      ],
    );
    assertAllFunctionsCall(
      'src/persistence/sqlite-sync-persistence-storage.ts',
      [
        ['replaceMapping', 'getSyncEngineIdentityState'],
        ['archiveMapping', 'getSyncEngineIdentityState'],
        ['archiveMappingByExternalId', 'getSyncEngineIdentityState'],
      ],
    );
    assertAllFunctionsCall(
      'src/persistence/remote-app-persistence.ts',
      [
        ['replaceMapping', 'getAsyncEngineIdentityState'],
        ['archiveMapping', 'getAsyncEngineIdentityState'],
        ['archiveMappingByExternalId', 'getAsyncEngineIdentityState'],
      ],
    );
    const identityState = readFileSync(path.join(
      packageRoot,
      'src/persistence/engine-identity-state.ts',
    ), 'utf8');
    expect(identityState).not.toContain(
      'createAsyncEngineIdentityPersistenceEffects',
    );
    expect(identityState).not.toContain(
      'createSyncEngineIdentityPersistenceEffects',
    );
    expect(identityState).not.toContain('hasAsyncEngineIdentityState');
    expect(identityState).not.toContain('hasSyncEngineIdentityState');
  });

  it('keeps composed TAR, Sync, and Bootstrap callers on the Identity seam', () => {
    assertFunctionCalls(
      'src/persistence/remote-sync-persistence.ts',
      [
        ['completeTriggerProcessing', ['replaceMapping']],
        ['activateBootstrapIn', ['replaceMapping']],
        ['applyContributionEffect', ['replaceMapping']],
        ['resolveCanonicalIdentity', ['resolveCanonicalIdentity']],
        ['getMappedTargetState', ['loadMappedTarget']],
        ['upsertDesiredProjection', ['upsertDesiredProjection']],
      ],
    );
  });

  it('routes production callers through the shared semantic seams', () => {
    const callerRoots = [
      'src/webhooks',
      'src/workers',
      'src/engine-runtime.ts',
      path.join(repositoryRoot, 'src'),
      path.join(repositoryRoot, 'apps'),
    ];
    const obsoletePersistencePaths = [
      /\b(?:persistence|database)\.resolveCanonicalIdentity\(/u,
      /\b(?:persistence|database)\.resolveMapping\(/u,
      /\b(?:persistence|database)\.getMappedTargetState\(/u,
      /\b(?:persistence|database)\.replaceMapping\(/u,
      /\b(?:persistence|database)\.deleteExpiredRecords\(/u,
      /\b(?:persistence|database)\.deleteExpiredSyncRecords\(/u,
    ];
    for (const root of callerRoots) {
      const rootPath = path.isAbsolute(root)
        ? root
        : path.join(packageRoot, root);
      const files = existsSync(rootPath) && !rootPath.endsWith('.ts')
        ? sourceFiles(rootPath)
        : [rootPath];
      for (const file of files) {
        if (file.endsWith('.test.ts')) continue;
        assertSourceRejects(file, obsoletePersistencePaths);
      }
    }
  });

  it('requires adapter methods to delegate shared semantic policy', () => {
    const identityState = readFileSync(path.join(
      packageRoot,
      'src/persistence/engine-identity-state.ts',
    ), 'utf8');
    expect(identityState).toContain(
      'export function selectEngineSupersededMappingIds',
    );
    assertFunctionCalls(
      'src/persistence/engine-identity-state.ts',
      [
        ['createSyncEngineIdentityState', [
          'executeEngineMappingReplacement',
          'executeEngineMappingArchival',
        ]],
        ['createAsyncEngineIdentityState', [
          'executeEngineMappingReplacement',
          'executeEngineMappingArchival',
        ]],
      ],
    );

    assertFunctionCalls(
      'src/persistence/sqlite-sync-persistence-storage.ts',
      [
        ['archiveSupersededReconciliationMappings', [
          'selectEngineSupersededMappingIds',
        ]],
      ],
    );
    for (const relativePath of [
      'src/persistence/sqlite-sync-persistence-storage.ts',
      'src/persistence/remote-app-persistence.ts',
    ]) {
      assertFunctionsDelegateEngineRetention(
        relativePath,
        [
          ['deleteExpiredRecords', 'cleanupTar'],
          ['deleteExpiredSyncRecords', 'cleanupSync'],
        ],
      );
    }
    assertFunctionCalls(
      'src/persistence/remote-sync-persistence.ts',
      [
        ['archiveSupersededMappings', [
          'archiveSupersededMappings',
        ]],
        ['bootstrapRequired', ['engineSyncBootstrapRequired']],
      ],
    );
    assertFunctionCalls(
      'src/persistence/remote-sync-storage.ts',
      [
        ['archiveSupersededMappings', [
          'selectEngineSupersededMappingIds',
        ]],
      ],
    );
    for (const adapter of [
      'src/persistence/mysql-app-persistence-execution.ts',
      'src/persistence/postgres-app-persistence-execution.ts',
    ]) {
      const source = readFileSync(
        path.join(packageRoot, adapter),
        'utf8',
      );
      expect(source).not.toMatch(/\bdeleteExpiredRecords\s*[:(]/u);
      expect(source).not.toContain('executeEngineMappingReplacement(');
      expect(source).not.toContain('executeEngineMappingArchival(');
    }
    const remoteExecutionContract = readFileSync(path.join(
      packageRoot,
      'src/persistence/remote-app-persistence-execution-contract.ts',
    ), 'utf8');
    expect(remoteExecutionContract).not.toMatch(
      /\bdeleteExpiredRecords\s*\(/u,
    );
    const retentionSource = readFileSync(path.join(
      packageRoot,
      'src/persistence/engine-retention.ts',
    ), 'utf8');
    expect(retentionSource).not.toContain(
      'EngineRetentionLegacyAdapter',
    );
    expect(retentionSource).not.toMatch(
      /if \(!\('effects' in adapter\)\)/u,
    );
  });

  it('contracts superseded Sync lifecycle compatibility paths', () => {
    const lifecycleSource = readFileSync(path.join(
      packageRoot,
      'src/persistence/engine-sync-lifecycle.ts',
    ), 'utf8');
    expect(lifecycleSource).not.toContain(
      'SyncEngineSyncLifecycleAdapter',
    );
    expect(lifecycleSource).not.toContain(
      'AsyncEngineSyncLifecycleAdapter',
    );
    expect(lifecycleSource).not.toMatch(
      /if \('module' in adapter\)/u,
    );

    for (const relativePath of [
      'src/persistence/sqlite-app-persistence.ts',
      'src/persistence/sqlite-sync-persistence-storage.ts',
      'src/persistence/remote-sync-cleanup.ts',
      'src/persistence/mysql-app-persistence-execution.ts',
      'src/persistence/postgres-app-persistence-execution.ts',
    ] as const) {
      const source = readFileSync(
        path.join(packageRoot, relativePath),
        'utf8',
      );
      expect(source, relativePath).not.toContain(
        'classifyEngineSyncHistory(',
      );
      expect(source, relativePath).not.toContain(
        'classifyEngineTarSyncHistory(',
      );
      expect(source, relativePath).not.toContain(
        'hasProtectedSyncHistory',
      );
      expect(source, relativePath).not.toContain(
        'classifyEngineSyncSnapshotHistory(',
      );
      expect(source, relativePath).not.toContain(
        'classifyEngineSyncRunHistory(',
      );
    }
    const retentionSource = readFileSync(path.join(
      packageRoot,
      'src/persistence/engine-retention.ts',
    ), 'utf8');
    expect(retentionSource).toContain("'syncHistory'");
    expect(retentionSource).not.toContain('classifyEngineTarSyncHistory(');
    expect(retentionSource).toContain('classifyEngineSyncSnapshotHistory(');
    expect(retentionSource).toContain('classifyEngineSyncRunHistory(');
  });

  it('keeps Sync lifecycle transitions independent of the composition barrel',
    () => {
      const lifecyclePath = path.join(
        packageRoot,
        'src/persistence/engine-sync-lifecycle.ts',
      );
      const lifecycleSource = readFileSync(lifecyclePath, 'utf8');
      const lifecycle = ts.createSourceFile(
        lifecyclePath,
        lifecycleSource,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
      );
      expect(
        lifecycle.statements.every(ts.isExportDeclaration),
        'engine-sync-lifecycle.ts must remain a composition barrel',
      ).toBe(true);
      expect(lifecycleSource).toContain(
        "export * from './engine-sync-lifecycle-transitions.js';",
      );
      expect(lifecycle.statements).toHaveLength(1);

      const transitionModules = [
        'engine-sync-bootstrap-activation-transition.ts',
        'engine-sync-bootstrap-review-transition.ts',
        'engine-sync-history-transition.ts',
        'engine-sync-lifecycle-transitions.ts',
        'engine-sync-occurrence-transition.ts',
        'engine-sync-polling-transition.ts',
        'engine-sync-reconciliation-transition.ts',
        'engine-sync-schedule-transition.ts',
      ];
      for (const transitionModule of transitionModules) {
        const transitionSource = readFileSync(path.join(
          packageRoot,
          'src/persistence',
          transitionModule,
        ), 'utf8');
        expect(
          transitionSource,
          `${transitionModule} must survive deletion of the lifecycle barrel`,
        ).not.toContain("from './engine-sync-lifecycle.js'");
      }
    });

  it('keeps lifecycle policy in deep modules and storage in adapters', () => {
    const deepModules = [
      'src/persistence/engine-identity-state.ts',
      'src/persistence/engine-sync-lifecycle.ts',
      'src/persistence/engine-sync-lifecycle-transitions.ts',
      'src/persistence/engine-sync-history-transition.ts',
      'src/persistence/engine-sync-bootstrap-review-transition.ts',
      'src/persistence/engine-sync-bootstrap-activation-transition.ts',
      'src/persistence/engine-sync-occurrence-transition.ts',
      'src/persistence/engine-sync-polling-transition.ts',
      'src/persistence/engine-sync-reconciliation-transition.ts',
      'src/persistence/engine-sync-schedule-transition.ts',
      'src/persistence/engine-retention.ts',
    ].map((relativePath) => path.join(packageRoot, relativePath));
    for (const deepModule of deepModules) {
      expect(
        readFileSync(deepModule, 'utf8'),
        path.relative(repositoryRoot, deepModule),
      ).not.toMatch(/\b(?:SELECT|INSERT|UPDATE|DELETE FROM)\b/u);
    }

    const dialectAdapters = [
      'src/persistence/sqlite-app-persistence.ts',
      'src/persistence/sqlite-sync-persistence-storage.ts',
      'src/persistence/remote-sync-persistence.ts',
      'src/persistence/remote-sync-cleanup.ts',
      'src/persistence/mysql-app-persistence-execution.ts',
      'src/persistence/postgres-app-persistence-execution.ts',
    ].map((relativePath) => path.join(packageRoot, relativePath));
    const ownedPolicyDefinitions = [
      /function planEngineMappingReplacement/u,
      /function selectEngineSupersededMappingIds/u,
      /function (?:assert|plan|evaluate|engine)[A-Z]\w*Sync/u,
      /function selectEngine(?:Tar|Sync)\w*RetentionIds/u,
    ];
    for (const adapter of dialectAdapters) {
      const source = readFileSync(adapter, 'utf8');
      for (const ownedPolicy of ownedPolicyDefinitions) {
        expect(source, path.relative(repositoryRoot, adapter))
          .not.toMatch(ownedPolicy);
      }
    }
    expect(readFileSync(
      path.join(
        packageRoot,
        'src/persistence/sqlite-sync-persistence-storage.ts',
      ),
      'utf8',
    )).not.toMatch(/executeEngineMapping(?:Replacement|Archival)\(/u);
    expect(readFileSync(
      path.join(packageRoot, 'src/persistence/remote-sync-persistence.ts'),
      'utf8',
    )).not.toMatch(/executeEngineMapping(?:Replacement|Archival)\(/u);
  });
});

function assertSourceFilesReject(
  roots: readonly string[],
  rejectedPatterns: readonly RegExp[],
): void {
  for (const root of roots) {
    const rootPath = path.isAbsolute(root)
      ? root
      : path.join(packageRoot, root);
    const files = existsSync(rootPath)
      && !rootPath.endsWith('.ts')
      ? sourceFiles(rootPath)
      : [rootPath];
    for (const file of files) {
      assertSourceRejects(file, rejectedPatterns);
    }
  }
}

function assertSourceRejects(
  file: string,
  rejectedPatterns: readonly RegExp[],
): void {
  const source = readFileSync(file, 'utf8');
  for (const rejectedPattern of rejectedPatterns) {
    expect(source, path.relative(repositoryRoot, file))
      .not.toMatch(rejectedPattern);
  }
}

function assertNoComposedTarLifecycle(file: string): void {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const lifecycleStages = new Map<string, string>([
    ['logTrigger', 'Trigger'],
    ['logAction', 'Action'],
    ['persistActionSet', 'Action'],
    ['logResult', 'Result'],
    ['recordDeliveryAttempt', 'Result'],
    ['updateActionStatus', 'Result'],
    ['updateTriggerStatus', 'Trigger completion'],
  ]);

  const visit = (node: ts.Node): void => {
    if (isFunctionLike(node)) {
      const stages = new Set<string>();
      const visitFunctionBody = (child: ts.Node): void => {
        if (child !== node && isFunctionLike(child)) {
          visit(child);
          return;
        }
        if (ts.isCallExpression(child)) {
          const expression = child.expression;
          const name = ts.isIdentifier(expression)
            ? expression.text
            : ts.isPropertyAccessExpression(expression)
              ? expression.name.text
              : undefined;
          const stage = name === undefined
            ? undefined
            : lifecycleStages.get(name);
          if (stage !== undefined) stages.add(stage);
        }
        ts.forEachChild(child, visitFunctionBody);
      };
      visitFunctionBody(node);
      expect(
        stages.size,
        `${path.relative(repositoryRoot, file)} composes ` +
          `${[...stages].join(' -> ')}`,
      ).toBeLessThanOrEqual(1);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

function assertFunctionCalls(
  relativePath: string,
  expectations: readonly [
    functionName: string,
    requiredCalls: readonly string[],
  ][],
): void {
  const file = path.join(packageRoot, relativePath);
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  for (const [functionName, requiredCalls] of expectations) {
    const matches: ts.Node[] = [];
    const visit = (node: ts.Node): void => {
      if (functionLikeName(node) === functionName) {
        matches.push(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(
      matches.length,
      `${relativePath} must declare ${functionName}`,
    ).toBeGreaterThan(0);
    expect(
      matches.some((match) => {
        const calls = new Set(functionCallNames(match));
        return requiredCalls.every((requiredCall) => calls.has(requiredCall));
      }),
      `${relativePath} ${functionName} must call ` +
        `${requiredCalls.join(' and ')}`,
    ).toBe(true);
  }
}

function assertFunctionsDelegateEngineRetention(
  relativePath: string,
  expectations: readonly [
    functionName: string,
    operationName: string,
  ][],
): void {
  const file = path.join(packageRoot, relativePath);
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const registeredRetentionLookups = new Set<string>();
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement)
      || !ts.isStringLiteral(statement.moduleSpecifier)
      || statement.moduleSpecifier.text !== './engine-retention.js'
      || statement.importClause?.namedBindings === undefined
      || !ts.isNamedImports(statement.importClause.namedBindings)
    ) {
      continue;
    }
    for (const binding of statement.importClause.namedBindings.elements) {
      const importedName = binding.propertyName?.text ?? binding.name.text;
      if (/^get(?:Sync|Async)EngineRetention$/u.test(importedName)) {
        registeredRetentionLookups.add(binding.name.text);
      }
    }
  }
  expect(
    registeredRetentionLookups.size,
    `${relativePath} must import registered Engine Retention access`,
  ).toBeGreaterThan(0);
  for (const [functionName, operationName] of expectations) {
    const matches: Array<ts.FunctionDeclaration | ts.MethodDeclaration> = [];
    const visit = (node: ts.Node): void => {
      if (
        functionLikeName(node) === functionName
        && (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node))
      ) {
        matches.push(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(
      matches.length,
      `${relativePath} must declare ${functionName}`,
    ).toBeGreaterThan(0);
    for (const match of matches) {
      const statements = match.body?.statements;
      expect(
        statements?.length,
        `${relativePath} ${functionName} must contain no local policy`,
      ).toBe(1);
      expect(
        statements !== undefined
          && ts.isReturnStatement(statements[0]!)
          && statements[0].expression !== undefined
          && ts.isCallExpression(statements[0].expression)
          && ts.isPropertyAccessExpression(statements[0].expression.expression)
          && statements[0].expression.expression.name.text === operationName
          && ts.isCallExpression(
            statements[0].expression.expression.expression,
          )
          && ts.isIdentifier(
            statements[0].expression.expression.expression.expression,
          )
          && registeredRetentionLookups.has(
            statements[0].expression.expression.expression.expression.text,
          ),
        `${relativePath} ${functionName} must delegate to ${operationName}`,
      ).toBe(true);
    }
  }
}

function assertAllFunctionsCall(
  relativePath: string,
  expectations: readonly [
    functionName: string,
    requiredCall: string,
  ][],
): void {
  const file = path.join(packageRoot, relativePath);
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  for (const [functionName, requiredCall] of expectations) {
    const matches: ts.Node[] = [];
    const visit = (node: ts.Node): void => {
      if (functionLikeName(node) === functionName) {
        matches.push(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    const matchingCalls = matches.filter(
      (match) => functionCallNames(match).includes(requiredCall),
    );
    expect(
      matchingCalls.length,
      `${relativePath} ${functionName} must enter ${requiredCall}`,
    ).toBeGreaterThan(0);
  }
}

function functionCallNames(node: ts.Node): string[] {
  const calls: string[] = [];
  const visit = (child: ts.Node): void => {
    if (ts.isCallExpression(child)) {
      const expression = child.expression;
      const name = ts.isIdentifier(expression)
        ? expression.text
        : ts.isPropertyAccessExpression(expression)
          ? expression.name.text
          : undefined;
      if (name !== undefined) calls.push(name);
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return calls;
}

function functionLikeName(node: ts.Node): string | undefined {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
    return node.name !== undefined && ts.isIdentifier(node.name)
      ? node.name.text
      : undefined;
  }
  if (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
    && ts.isPropertyAssignment(node.parent)
    && ts.isIdentifier(node.parent.name)
  ) {
    return node.parent.name.text;
  }
  return undefined;
}

function isFunctionLike(node: ts.Node): boolean {
  return ts.isFunctionDeclaration(node)
    || ts.isMethodDeclaration(node)
    || ts.isFunctionExpression(node)
    || ts.isArrowFunction(node)
    || ts.isConstructorDeclaration(node);
}
