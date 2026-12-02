// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);
const packageWorkspaces = [
  {
    name: '@niceandjunky/bridgekit-engine',
    directory: 'packages/engine',
    runtimeModules: [
      'contracts/action-delivery-driver',
      'contracts/action-dependency',
      'contracts/action-operation',
      'contracts/app-client',
      'contracts/contract-factories',
      'contracts/contract-registry',
      'contracts/contract-schemas',
      'contracts/contract-types',
      'contracts/desire-generation',
      'contracts/entity-persistence',
      'contracts/host-contribution',
      'contracts/polling-persistence',
      'contracts/process-reaction',
      'contracts/reconciliation-persistence',
      'contracts/schema-helpers',
      'contracts/sync-persistence',
      'contracts/sync-schedule',
      'engine-bootstrap',
      'engine-configuration',
      'engine-runtime',
      'error-category',
      'index',
      'persistence/database',
      'persistence/migrations/006_add_actions_status',
      'persistence/migrations/007_add_actions_updated_at',
      'persistence/migrations/008_add_pluggable_architecture_tables',
      'persistence/migrations/009_enforce_mapped_identity_uniqueness',
      'persistence/migrations/010_canonical_tar_action_results',
      'persistence/migrations/011_trigger_processing_claim',
      'persistence/migrations/012_remove_shipping_metadata',
      'persistence/migrations/013_separate_processing_and_delivery',
      'persistence/migrations/014_poll_and_sync',
      'persistence/migrations/015_sync_schedules',
      'persistence/migrations/016_sync_bootstrap',
      'persistence/migrations/017_sync_bootstrap_review',
      'persistence/migrations/019_sync_bootstrap_delivery',
      'persistence/migrations/020_action_dependencies',
      'persistence/migrations/021_sync_generations',
      'persistence/sqlite-tar-repository',
      'sync/schedule',
      'webhooks/action-delivery',
      'webhooks/app-client',
      'webhooks/deduplication-engine',
      'webhooks/deduplication',
      'webhooks/handler',
      'webhooks/health-check',
      'webhooks/hmac',
      'webhooks/payload-validator',
      'webhooks/request-orchestrator',
      'webhooks/schemas',
      'webhooks/tar-logger',
      'webhooks/trigger-processor',
      'worker-jobs',
      'workers/action-delivery-worker',
      'workers/cleanup-worker',
      'workers/processing-worker',
      'workers/sync-schedule-worker',
      'workers/worker-failure',
    ],
  },
  {
    name: '@niceandjunky/bridgekit-baseline',
    directory: 'packages/baseline',
    runtimeModules: [
      'api/api-driver',
      'api/authentication',
      'api/http-status',
      'api/pagination',
      'index',
      'sqlite/sqlite-driver',
    ],
  },
] as const;

interface PackFile {
  path: string;
}

interface PackResult {
  files: PackFile[];
}

beforeAll(() => {
  execFileSync(
    'npm',
    ['run', 'build:engine'],
    {
      cwd: repositoryRoot,
      stdio: 'pipe',
      timeout: 120_000,
    },
  );
  execFileSync(
    'npm',
    ['run', 'build:baseline'],
    {
      cwd: repositoryRoot,
      stdio: 'pipe',
      timeout: 120_000,
    },
  );
}, 120_000);

describe.each(packageWorkspaces)('$name package boundary', (workspace) => {
  const packageRoot = path.join(repositoryRoot, workspace.directory);
  const manifest = JSON.parse(
    readFileSync(path.join(packageRoot, 'package.json'), 'utf8'),
  ) as {
    dependencies: Record<string, string>;
    exports: Record<string, unknown>;
    files: string[];
  };
  let packedPaths: string[];

  beforeAll(() => {
    const [result] = JSON.parse(execFileSync(
      'npm',
      ['pack', '--workspace', workspace.name, '--dry-run', '--json', '--ignore-scripts'],
      {
        cwd: repositoryRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 60_000,
      },
    )) as PackResult[];
    packedPaths = result?.files.map(({ path: filePath }) => filePath) ?? [];
  }, 60_000);

  it('publishes only its package root', () => {
    expect(Object.keys(manifest.exports)).toEqual(['.']);
    expect([...manifest.files].sort()).toEqual([
      'LICENSE',
      'NOTICE',
      'README.md',
      ...expectedRuntimeFiles(workspace.runtimeModules),
    ].sort());
  });

  it('contains exactly the reviewed runtime, declaration, map, and asset files', () => {
    expect([...packedPaths].sort()).toEqual([
      'package.json',
      'LICENSE',
      'NOTICE',
      'README.md',
      ...expectedRuntimeFiles(workspace.runtimeModules),
    ].sort());
  });
});

function expectedRuntimeFiles(runtimeModules: readonly string[]): string[] {
  return runtimeModules.flatMap((modulePath) => [
    `dist/${modulePath}.js`,
    `dist/${modulePath}.js.map`,
    `dist/${modulePath}.d.ts`,
    `dist/${modulePath}.d.ts.map`,
  ]);
}

describe('external consumer imports', () => {
  it('uses only declared package-root dependencies', () => {
    const consumerSource = readFileSync(
      path.join(repositoryRoot, 'tests/package-smoke/src/index.ts'),
      'utf8',
    );
    const packageImports = [...consumerSource.matchAll(
      /from ['"]([^'"]+)['"]/g,
    )].map((match) => match[1])
      .filter((specifier) => !specifier.startsWith('.') && !specifier.startsWith('node:'))
      .sort();

    expect(packageImports).toEqual([
      '@niceandjunky/bridgekit-baseline',
      '@niceandjunky/bridgekit-engine',
    ]);
    expect(consumerSource).not.toMatch(
      /from ['"](?:bridgekit\/|@niceandjunky\/bridgekit-(?:engine|baseline)\/|(?:\.\.\/)+(?:src|packages|apps)\/)/,
    );
  });

  it('keeps Engine below Baseline in dependency direction', () => {
    const engineManifest = packageManifest('packages/engine');
    const baselineManifest = packageManifest('packages/baseline');

    expect(engineManifest.dependencies)
      .not.toHaveProperty('@niceandjunky/bridgekit-baseline');
    expect(
      baselineManifest.dependencies['@niceandjunky/bridgekit-engine'],
    ).toBe(engineManifest.version);
  });
});

function packageManifest(
  directory: string,
): {
  version: string;
  dependencies: Record<string, string>;
} {
  return JSON.parse(
    readFileSync(path.join(repositoryRoot, directory, 'package.json'), 'utf8'),
  ) as {
    version: string;
    dependencies: Record<string, string>;
  };
}
