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

    const persistenceContract = readFileSync(path.join(
      packageRoot,
      'src/persistence/app-persistence-contract.ts',
    ), 'utf8');
    expect(persistenceContract).not.toContain('acceptWebhookTrigger(');
    expect(persistenceContract).not.toContain('logActionSet(');
    expect(persistenceContract).not.toContain(
      'markActionDeliveryExhausted(',
    );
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
      const source = readFileSync(file, 'utf8');
      for (const rejectedPattern of rejectedPatterns) {
        expect(source, path.relative(repositoryRoot, file))
          .not.toMatch(rejectedPattern);
      }
    }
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

function isFunctionLike(node: ts.Node): boolean {
  return ts.isFunctionDeclaration(node)
    || ts.isMethodDeclaration(node)
    || ts.isFunctionExpression(node)
    || ts.isArrowFunction(node)
    || ts.isConstructorDeclaration(node);
}
