// SPDX-License-Identifier: Apache-2.0
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const sourceRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

interface SourceModule {
  relativePath: string;
  contents: string;
  imports: readonly string[];
}

function collectSourceModules(directory: string): SourceModule[] {
  const modules: SourceModule[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      modules.push(...collectSourceModules(fullPath));
      continue;
    }
    if (
      !entry.name.endsWith('.ts')
      || entry.name.endsWith('.test.ts')
      || entry.name.endsWith('.e2e.test.ts')
      || relative(fullPath).startsWith('__tests__/fixtures/')
    ) {
      continue;
    }

    const contents = readFileSync(fullPath, 'utf8');
    modules.push({
      relativePath: relative(fullPath),
      contents,
      imports: extractImports(contents),
    });
  }
  return modules;
}

function extractImports(contents: string): string[] {
  const imports = new Set<string>();
  const importPattern =
    /(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const dynamicImportPattern = /import\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const pattern of [importPattern, dynamicImportPattern]) {
    for (const match of contents.matchAll(pattern)) {
      if (match[1]) imports.add(match[1]);
    }
  }
  return [...imports];
}

function relative(filePath: string): string {
  return path.relative(sourceRoot, filePath).split(path.sep).join('/');
}

function resolveImport(importer: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  const candidate = path.posix.normalize(
    path.posix.join(path.posix.dirname(importer), specifier),
  );
  return candidate.endsWith('.js')
    ? `${candidate.slice(0, -3)}.ts`
    : candidate;
}

function reachableModules(
  start: string,
  graph: ReadonlyMap<string, readonly string[]>,
): string[] {
  const visited = new Set<string>();
  const pending = [...(graph.get(start) ?? [])];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    pending.push(...(graph.get(current) ?? []));
  }
  return [...visited];
}

const modules = collectSourceModules(sourceRoot);
const moduleByPath = new Map(modules.map((module) => [
  module.relativePath,
  module,
]));
const graph = new Map(modules.map((module) => [
  module.relativePath,
  module.imports
    .map((specifier) => resolveImport(module.relativePath, specifier))
    .filter((resolved): resolved is string => resolved !== undefined),
]));

describe('architecture boundaries', () => {
  it('keeps engine-owned modules independent of concrete hosts and vendors', () => {
    const forbiddenHostPaths = /^(systems\/(?:hr|learning|app)|drivers\/(?:cornerstone|zellis)|adapters\/)/;
    const violations = modules
      .filter(({ relativePath }) => relativePath.startsWith('engine/'))
      .flatMap(({ relativePath }) => reachableModules(relativePath, graph)
        .filter((dependency) => forbiddenHostPaths.test(dependency))
        .map((dependency) => `${relativePath} -> ${dependency}`));

    expect(violations).toEqual([]);
  });

  it('keeps engine production modules off compatibility composition', () => {
    const forbiddenCompositionPaths =
      /^(?:env|systems\/(?:bootstrap|contribution|registry))\.ts$/;
    const violations = modules
      .filter(({ relativePath }) => relativePath.startsWith('engine/'))
      .flatMap(({ relativePath }) => reachableModules(relativePath, graph)
        .filter((dependency) => forbiddenCompositionPaths.test(dependency))
        .map((dependency) => `${relativePath} -> ${dependency}`));

    expect(violations).toEqual([]);
  });

  it('keeps engine implementation host-neutral', () => {
    const violations = modules
      .filter(({ relativePath }) => relativePath.startsWith('engine/'))
      .filter(({ contents }) =>
        /createEmployee|updateEmployee|createPerson|loadPerson|updatePersonProjection|createEmployee|loadEmployee|updateEmployeeProjection|system-hr|entity-employee/.test(
          contents,
        ))
      .map(({ relativePath }) => relativePath);

    expect(violations).toEqual([]);
  });

  it('keeps System business modules on engine public contracts', () => {
    const systemBusinessRoots = [
      'systems/app/entities/',
      'systems/app/processes.ts',
      'systems/app/entity-persistence.ts',
      'systems/app/migrations/',
      'systems/hr/',
      'systems/learning/',
    ];
    const violations = modules
      .filter(({ relativePath }) =>
        systemBusinessRoots.some((root) => relativePath.startsWith(root)))
      .flatMap(({ relativePath }) =>
        reachableModules(relativePath, graph)
          .filter((dependency) =>
            dependency.startsWith('engine/')
            && !dependency.startsWith('engine/contracts/'))
          .map((dependency) => `${relativePath} -> ${dependency}`));

    expect(violations).toEqual([]);
  });

  it('keeps System business modules off runtime implementation packages', () => {
    const systemBusinessRoots = [
      'systems/app/entities/',
      'systems/app/processes.ts',
      'systems/app/entity-persistence.ts',
      'systems/app/migrations/',
      'systems/hr/',
      'systems/learning/',
    ];
    const forbiddenPackages = /^(?:fastify|bree)(?:\/|$)/;
    const violations = modules
      .filter(({ relativePath }) =>
        systemBusinessRoots.some((root) => relativePath.startsWith(root)))
      .flatMap(({ relativePath, imports }) => imports
        .filter((specifier) => forbiddenPackages.test(specifier))
        .map((specifier) => `${relativePath} -> ${specifier}`));

    expect(violations).toEqual([]);
  });

  it('keeps Drivers independent of System business modules', () => {
    const forbiddenSystemBusiness =
      /^systems\/(?:hr|learning|app)(?:\/|$)/;
    const violations = modules
      .filter(({ relativePath }) => relativePath.startsWith('drivers/'))
      .flatMap(({ relativePath }) =>
        reachableModules(relativePath, graph)
          .filter((dependency) => forbiddenSystemBusiness.test(dependency))
          .map((dependency) => `${relativePath} -> ${dependency}`));

    expect(violations).toEqual([]);
  });

  it('contains no migration compatibility forms', () => {
    const compatibilityPattern =
      /registerCompatibility|legacyCompatibility|compatibilityActionDeliveryDriverContributions|createProcessReactionRegistry|registerAdapter\(/;
    const compatibilityModules = modules
      .filter(({ contents }) => compatibilityPattern.test(contents))
      .map(({ relativePath }) => relativePath);

    expect(compatibilityModules).toEqual([]);
  });

  it('resolves every local production import in the graph', () => {
    const missing = [...graph.entries()]
      .flatMap(([importer, dependencies]) => dependencies
        .filter((dependency) => !moduleByPath.has(dependency))
        .map((dependency) => `${importer} -> ${dependency}`));

    expect(missing).toEqual([]);
  });

  it('detects transitive forbidden dependencies in import graphs', () => {
    const graph = new Map([
      ['systems/example/process.ts', ['engine/contracts/public.ts']],
      ['engine/contracts/public.ts', ['engine/persistence/private.ts']],
    ]);

    expect(reachableModules(
      'systems/example/process.ts',
      graph,
    )).toContain('engine/persistence/private.ts');
  });
});
