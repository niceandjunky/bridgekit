// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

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

describe('Engine TAR ownership', () => {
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

  it('requires TAR lifecycle policy to survive adapter deletion', () => {
    assertObjectPropertyCalls(
      'src/persistence/engine-tar.ts',
      'createSyncEngineTar',
      {
        acceptWebhook: 'acceptWebhook',
        claimTriggers: 'claimTriggers',
        completeTrigger: 'completeTrigger',
        claimActions: 'claimActions',
        recordActionOutcome: 'recordActionOutcome',
        recordWorkerFailure: 'recordWorkerFailure',
      },
    );
    assertObjectPropertyCalls(
      'src/persistence/engine-tar.ts',
      'createAsyncEngineTar',
      {
        acceptWebhook: 'acceptWebhook',
        claimTriggers: 'claimTriggers',
        completeTrigger: 'completeTrigger',
        claimActions: 'claimActions',
        recordActionOutcome: 'recordActionOutcome',
        recordWorkerFailure: 'recordWorkerFailure',
      },
    );
    assertReceiverCalls(
      'src/persistence/engine-tar.ts',
      [
        ['acceptWebhook', [
          'claimWebhookDeduplication',
          'logTrigger',
        ]],
        ['claimTriggers', [
          'listPendingTriggers',
          'claimTrigger',
          'updateTriggerStatus',
        ]],
        ['completeTrigger', [
          'loadTriggerStatus',
          'completeTriggerProcessing',
          'updateTriggerStatus',
        ]],
        ['claimActions', [
          'listPendingActions',
          'claimAction',
          'loadAction',
        ]],
        ['recordActionOutcome', [
          'loadAction',
          'recordDeliveryAttempt',
          'logResult',
          'updateActionFromOutcome',
          'updateDeliveryStatus',
          'loadResult',
        ]],
        ['recordWorkerFailure', [
          'logTrigger',
          'logAction',
          'logResult',
          'updateActionStatus',
          'updateTriggerStatus',
        ]],
      ],
      'storage',
    );
    assertFunctionCalls(
      'src/persistence/engine-tar.ts',
      [
        ['registerSyncEngineTar', [
          'registerEngineTar',
          'createSyncEngineTar',
        ]],
        ['registerAsyncEngineTar', [
          'registerEngineTar',
          'createAsyncEngineTar',
        ]],
        ['getSyncEngineTar', [
          'getEngineTarRegistration',
          'createSyncEngineTar',
        ]],
        ['getAsyncEngineTar', [
          'getEngineTarRegistration',
          'createAsyncEngineTar',
        ]],
      ],
    );

    for (const relativePath of [
      'src/persistence/sqlite-app-persistence.ts',
      'src/persistence/remote-app-persistence.ts',
    ]) {
      assertFunctionCalls(relativePath, [
        ['engineTarStorage', ['createEngineTarPersistenceEffects']],
      ]);
    }
    assertClassConstructorCalls(
      'src/persistence/sqlite-app-persistence.ts',
      'SessionAppPersistenceOperations',
      ['registerAsyncEngineTar'],
    );
    assertClassConstructorCalls(
      'src/persistence/sqlite-app-persistence.ts',
      'SqliteAppPersistence',
      ['registerSyncEngineTar', 'createEngineTarPersistenceEffects'],
    );
    assertClassConstructorCalls(
      'src/persistence/remote-app-persistence.ts',
      'RemotePersistenceOperations',
      ['registerAsyncEngineTar'],
    );
    assertClassConstructorCalls(
      'src/persistence/remote-app-persistence.ts',
      'RemoteAppPersistence',
      ['remoteTarPersistence', 'selectRemoteAppPersistenceExecution'],
    );
    assertClassConstructorCalls(
      'src/persistence/remote-app-persistence.ts',
      'RemoteTransaction',
      ['remoteTarPersistence'],
    );
    assertFunctionCalls(
      'src/persistence/mysql-app-persistence.ts',
      [
        ['openMysqlAppPersistence', [
          'RemoteAppPersistence',
          'selectRemoteAppPersistenceExecution',
        ]],
      ],
    );
    assertFunctionCalls(
      'src/persistence/postgres-app-persistence.ts',
      [
        ['openPostgresAppPersistence', ['RemoteAppPersistence']],
      ],
    );

    for (const relativePath of [
      'src/persistence/sqlite-app-persistence.ts',
      'src/persistence/sqlite-tar-repository.ts',
      'src/persistence/remote-app-persistence.ts',
      'src/persistence/remote-app-persistence-execution-contract.ts',
      'src/persistence/mysql-app-persistence-execution.ts',
      'src/persistence/postgres-app-persistence-execution.ts',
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
      'src/persistence/sqlite-tar-repository.ts',
    ];
    const sharedLifecyclePolicy = [
      /logActionSet\(/u,
      /markActionDeliveryExhausted\(/u,
      /ACTION_DELIVERY_ATTEMPTS_EXHAUSTED/u,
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
    const compatibilityFiles = new Set([
      path.join(packageRoot, 'src/webhooks/app-client.ts'),
    ]);

    for (const root of callerRoots) {
      const rootPath = path.isAbsolute(root)
        ? root
        : path.join(packageRoot, root);
      const files = existsSync(rootPath) && !rootPath.endsWith('.ts')
        ? sourceFiles(rootPath)
        : [rootPath];
      for (const file of files) {
        if (compatibilityFiles.has(file) || file.endsWith('.test.ts')) continue;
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
      'src/persistence/sqlite-app-persistence.ts',
      [
        ['replaceMapping', ['planEngineMappingReplacement']],
        ['archiveSupersededReconciliationMappings', [
          'selectEngineSupersededMappingIds',
        ]],
        ['deleteExpiredRecordsAtSelection', [
          'selectEngineTarRetentionIds',
        ]],
        ['deleteExpiredSyncRecordsAtSelection', [
          'selectEngineSyncSnapshotRetentionIds',
          'selectEngineSyncRunRetentionIds',
        ]],
      ],
    );
    assertFunctionCalls(
      'src/persistence/remote-sync-persistence.ts',
      [
        ['requestManualSyncRun', ['engineManualSyncRunRejection']],
        ['replaceMapping', ['planEngineMappingReplacement']],
        ['archiveSupersededMappings', [
          'selectEngineSupersededMappingIds',
        ]],
        ['setScheduleEnabled', ['planEngineSyncScheduleIntent']],
        ['bootstrapRequired', ['engineSyncBootstrapRequired']],
      ],
    );
    assertFunctionCalls(
      'src/persistence/remote-sync-cleanup.ts',
      [
        ['deleteExpiredRemoteSyncRecords', [
          'selectEngineSyncSnapshotRetentionIds',
          'selectEngineSyncRunRetentionIds',
        ]],
      ],
    );
    for (const adapter of [
      'src/persistence/mysql-app-persistence-execution.ts',
      'src/persistence/postgres-app-persistence-execution.ts',
    ]) {
      assertFunctionCalls(
        adapter,
        [
          ['replaceMapping', ['planEngineMappingReplacement']],
          ['deleteExpiredRecords', ['selectEngineTarRetentionIds']],
        ],
      );
    }
  });

  it('keeps lifecycle policy in deep modules and storage in adapters', () => {
    const deepModules = [
      'src/persistence/engine-identity-state.ts',
      'src/persistence/engine-sync-lifecycle.ts',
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

function assertObjectPropertyCalls(
  relativePath: string,
  functionName: string,
  expectations: Readonly<Record<string, string>>,
): void {
  const file = path.join(packageRoot, relativePath);
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const functions: ts.FunctionDeclaration[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isFunctionDeclaration(node)
      && node.name?.text === functionName
    ) {
      functions.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(
    functions.length,
    `${relativePath} must declare ${functionName}`,
  ).toBeGreaterThan(0);

  for (const [propertyName, calledFunction] of Object.entries(
    expectations,
  )) {
    const matches = functions.some((functionNode) => {
      let found = false;
      const visitProperty = (node: ts.Node): void => {
        if (
          ts.isPropertyAssignment(node)
          && ts.isIdentifier(node.name)
          && node.name.text === propertyName
          && functionCallNames(node.initializer).includes(calledFunction)
        ) {
          found = true;
        }
        ts.forEachChild(node, visitProperty);
      };
      visitProperty(functionNode);
      return found;
    });
    expect(
      matches,
      `${relativePath} ${functionName}.${propertyName} must call ` +
        calledFunction,
    ).toBe(true);
  }
}

function assertReceiverCalls(
  relativePath: string,
  expectations: readonly [
    functionName: string,
    requiredCalls: readonly string[],
  ][],
  receiverName: string,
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
    const matches: ts.FunctionDeclaration[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isFunctionDeclaration(node)
        && node.name?.text === functionName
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
    expect(
      matches.some((match) => {
        const calls = new Set<string>();
        const visitCalls = (node: ts.Node): void => {
          if (
            ts.isCallExpression(node)
            && ts.isPropertyAccessExpression(node.expression)
            && ts.isIdentifier(node.expression.expression)
            && node.expression.expression.text === receiverName
          ) {
            calls.add(node.expression.name.text);
          }
          ts.forEachChild(node, visitCalls);
        };
        visitCalls(match);
        return requiredCalls.every((requiredCall) => calls.has(requiredCall));
      }),
      `${relativePath} ${functionName} must call ` +
        `${requiredCalls.join(' and ')} on ${receiverName}`,
    ).toBe(true);
  }
}

function assertClassConstructorCalls(
  relativePath: string,
  className: string,
  requiredCalls: readonly string[],
): void {
  const file = path.join(packageRoot, relativePath);
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  let constructor: ts.ConstructorDeclaration | undefined;
  const visit = (node: ts.Node): void => {
    if (
      ts.isClassDeclaration(node)
      && node.name?.text === className
    ) {
      constructor = node.members.find(ts.isConstructorDeclaration);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(
    constructor,
    `${relativePath} must declare ${className}'s constructor`,
  ).toBeDefined();
  const calls = new Set(functionCallNames(constructor!));
  expect(
    requiredCalls.every((requiredCall) => calls.has(requiredCall)),
    `${relativePath} ${className} constructor must call ` +
      `${requiredCalls.join(' and ')}`,
  ).toBe(true);
}

function functionCallNames(node: ts.Node): string[] {
  const calls: string[] = [];
  const visit = (child: ts.Node): void => {
    if (ts.isCallExpression(child) || ts.isNewExpression(child)) {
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
  return undefined;
}

function isFunctionLike(node: ts.Node): boolean {
  return ts.isFunctionDeclaration(node)
    || ts.isMethodDeclaration(node)
    || ts.isFunctionExpression(node)
    || ts.isArrowFunction(node)
    || ts.isConstructorDeclaration(node);
}
