// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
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

  it('keeps shared TAR lifecycle semantics out of runtime and Dialect code', () => {
    const ownershipRoots = [
      'src/webhooks',
      'src/workers',
      'src/persistence/mysql-app-persistence-execution.ts',
      'src/persistence/postgres-app-persistence-execution.ts',
      'src/persistence/sqlite-tar-repository.ts',
      path.join(repositoryRoot, 'src'),
      path.join(repositoryRoot, 'apps'),
    ];
    const semanticCalls = [
      /\.tar\.logActionSet\(/u,
      /\.tar\.markActionDeliveryExhausted\(/u,
      /new TARLogger\(/u,
      /\.acceptWebhookTrigger\(/u,
    ];

    for (const root of ownershipRoots) {
      const rootPath = path.isAbsolute(root)
        ? root
        : path.join(packageRoot, root);
      const files = existsSync(rootPath)
        && !rootPath.endsWith('.ts')
        ? sourceFiles(rootPath)
        : [rootPath];
      for (const file of files) {
        const source = readFileSync(file, 'utf8');
        for (const semanticCall of semanticCalls) {
          expect(source, path.relative(packageRoot, file))
            .not.toMatch(semanticCall);
        }
      }
    }
  });
});
