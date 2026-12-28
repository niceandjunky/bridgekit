// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';

const sourceRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const repositoryRoot = path.resolve(sourceRoot, '..');
const enginePackageRoot = path.join(repositoryRoot, 'packages/engine');
const enginePackageSourceRoot = path.join(enginePackageRoot, 'src');
const baselinePackageRoot = path.join(repositoryRoot, 'packages/baseline');
const baselinePackageSourceRoot = path.join(baselinePackageRoot, 'src');
const clientPackageRoot = path.join(repositoryRoot, 'apps/example');
const clientPackageSourceRoot = path.join(clientPackageRoot, 'src');
const templateExampleSourceRoot = path.join(
  repositoryRoot,
  'packages/create-bridgekit-project/templates/example/src',
);
const syncPersistenceContractPath = path.join(
  enginePackageSourceRoot,
  'contracts/sync-persistence.ts',
);

interface SourceModule {
  relativePath: string;
  contents: string;
  imports: readonly string[];
}

function collectSourceModules(
  directory: string,
  relativeRoot = sourceRoot,
): SourceModule[] {
  const modules: SourceModule[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      modules.push(...collectSourceModules(fullPath, relativeRoot));
      continue;
    }
    if (
      !entry.name.endsWith('.ts')
      || entry.name.endsWith('.test.ts')
      || relative(fullPath, relativeRoot).startsWith('__tests__/fixtures/')
    ) {
      continue;
    }

    const contents = readFileSync(fullPath, 'utf8');
    modules.push({
      relativePath: relative(fullPath, relativeRoot),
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

function hasPrimitiveSyncContributionDispatch(contents: string): boolean {
  const sourceFile = ts.createSourceFile(
    'sync-contribution.ts',
    contents,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const allowedKinds = new Set<ts.StringLiteral>();

  function collectRegistrationKinds(node: ts.Node): void {
    if (
      ts.isCallExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === 'defineSyncPersistenceContribution'
    ) {
      const definition = node.arguments[0];
      if (definition !== undefined && ts.isObjectLiteralExpression(definition)) {
        const kind = definition.properties.find(
          (property): property is ts.PropertyAssignment =>
            ts.isPropertyAssignment(property)
            && ts.isIdentifier(property.name)
            && property.name.text === 'kind',
        )?.initializer;
        if (
          kind !== undefined
          && ts.isStringLiteral(kind)
          && kind.text.startsWith('APPLY_SYNC_')
        ) {
          allowedKinds.add(kind);
        }
      }
    }
    ts.forEachChild(node, collectRegistrationKinds);
  }

  collectRegistrationKinds(sourceFile);

  let found = false;
  function inspectDispatches(node: ts.Node): void {
    if (
      ts.isIdentifier(node)
      && node.text === 'applyContribution'
    ) {
      found = true;
      return;
    }
    const literal = ts.isStringLiteral(node)
      ? node.text
      : ts.isNoSubstitutionTemplateLiteral(node)
        ? node.text
        : undefined;
    if (
      literal === 'applyContribution'
      || (
        literal !== undefined
        && primitiveSyncCommandPrefixes.some((prefix) =>
          literal.startsWith(prefix))
        && !(
          ts.isStringLiteral(node)
          && allowedKinds.has(node)
        )
      )
    ) {
      found = true;
      return;
    }
    if (
      ts.isTemplateExpression(node)
      && primitiveSyncCommandPrefixes.some((prefix) =>
        node.head.text.startsWith(prefix))
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, inspectDispatches);
  }

  inspectDispatches(sourceFile);
  return found;
}

function hasDialectSqlBranch(contents: string): boolean {
  const sourceFile = ts.createSourceFile(
    'persistence.ts',
    contents,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  let found = false;
  const dialectLiterals = new Set(['postgres', 'mysql', 'mariadb']);
  const isDialectCondition = (condition: ts.Expression): boolean => {
    let foundLiteral = false;
    const inspect = (node: ts.Node): void => {
      if (
        ts.isStringLiteral(node) &&
        dialectLiterals.has(node.text)
      ) {
        foundLiteral = true;
      }
      ts.forEachChild(node, inspect);
    };
    inspect(condition);
    return foundLiteral;
  };
  const containsSqlShape = (node: ts.Node): boolean =>
    /\b(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b|\.execute\s*\(|\bsql\b/iu
      .test(node.getText(sourceFile));
  const visit = (node: ts.Node): void => {
    if (
      ts.isIfStatement(node) &&
      isDialectCondition(node.expression) &&
      (containsSqlShape(node.thenStatement) ||
        (node.elseStatement !== undefined &&
          containsSqlShape(node.elseStatement)))
    ) {
      found = true;
    }
    if (
      ts.isConditionalExpression(node) &&
      isDialectCondition(node.condition) &&
      (containsSqlShape(node.whenTrue) ||
        containsSqlShape(node.whenFalse))
    ) {
      found = true;
    }
    if (
      ts.isSwitchStatement(node) &&
      isDialectCondition(node.expression) &&
      node.caseBlock.clauses.some((clause) =>
        clause.statements.some(containsSqlShape))
    ) {
      found = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function hasDisallowedSharedSqlReplacement(contents: string): boolean {
  const sourceFile = ts.createSourceFile(
    'persistence.ts',
    contents,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  let found = false;
  const allowed = new Set([
    "retentionPredicate.replaceAll('candidate.', 'sync_runs.')",
  ]);
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (
        node.expression.name.text === 'replace' ||
        node.expression.name.text === 'replaceAll'
      ) &&
      !allowed.has(node.getText(sourceFile))
    ) {
      found = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function collectPrimitiveSyncCommandKinds(
  program: ts.Program,
  checker: ts.TypeChecker,
): Set<string> {
  const sourceFile = program.getSourceFile(syncPersistenceContractPath);
  if (sourceFile === undefined) {
    throw new Error('Missing Sync persistence contract source');
  }
  const commandAlias = sourceFile.statements.find(
    (statement): statement is ts.TypeAliasDeclaration =>
      ts.isTypeAliasDeclaration(statement)
      && statement.name.text === 'SyncPersistenceCommand',
  );
  if (commandAlias === undefined) {
    throw new Error('Missing SyncPersistenceCommand type');
  }
  const commandType = checker.getTypeFromTypeNode(commandAlias.type);
  const kinds = new Set<string>();

  for (const member of commandType.isUnion()
    ? commandType.types
    : [commandType]) {
    const kindProperty = checker.getPropertyOfType(member, 'kind');
    if (kindProperty === undefined) {
      throw new Error('Sync persistence command has no kind discriminant');
    }
    const kindType = checker.getTypeOfSymbolAtLocation(
      kindProperty,
      commandAlias,
    );
    collectStringLiteralTypes(kindType);
  }

  function collectStringLiteralTypes(type: ts.Type): void {
    if (type.isUnion()) {
      for (const member of type.types) {
        collectStringLiteralTypes(member);
      }
      return;
    }
    if (type.flags & ts.TypeFlags.StringLiteral) {
      kinds.add((type as ts.StringLiteralType).value);
      return;
    }
    throw new Error(
      `Sync persistence command kind is not a string literal: ` +
        checker.typeToString(type),
    );
  }

  return kinds;
}

function relative(filePath: string, relativeRoot = sourceRoot): string {
  return path.relative(relativeRoot, filePath).split(path.sep).join('/');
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

function enginePersistenceToSyncViolations(
  sourceModules: readonly SourceModule[],
): string[] {
  return sourceModules.flatMap(({ relativePath, imports }) =>
    relativePath.startsWith('persistence/')
      ? imports.flatMap((specifier) => {
          const resolved = resolveImport(relativePath, specifier);
          return resolved?.startsWith('sync/')
            ? [`${relativePath} -> ${resolved}`]
            : [];
        })
      : []
  );
}

function engineSyncToPersistenceViolations(
  sourceModules: readonly SourceModule[],
): string[] {
  return sourceModules.flatMap(({ relativePath, imports }) =>
    relativePath.startsWith('sync/')
      ? imports.flatMap((specifier) => {
          const resolved = resolveImport(relativePath, specifier);
          return resolved?.startsWith('persistence/')
            && resolved !== 'persistence/index.ts'
            ? [`${relativePath} -> ${resolved}`]
            : [];
        })
      : []
  );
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

function localImportGraph(
  sourceModules: readonly SourceModule[],
): Map<string, readonly string[]> {
  return new Map(sourceModules.map((module) => [
    module.relativePath,
    module.imports
      .map((specifier) => resolveImport(module.relativePath, specifier))
      .filter((resolved): resolved is string => resolved !== undefined),
  ]));
}

function referencesProcessGlobal(
  filePath: string,
  program: ts.Program,
  checker: ts.TypeChecker,
  productionRoot = sourceRoot,
): boolean {
  const sourceFile = program.getSourceFile(filePath);
  if (sourceFile === undefined) {
    throw new Error(`Missing TypeScript program source: ${filePath}`);
  }
  let found = false;
  function visit(node: ts.Node): void {
    if (
      ts.isIdentifier(node)
      && (node.text === 'process'
        || node.text === 'global'
        || node.text === 'globalThis'
        || node.text === 'require')
    ) {
      const symbol = checker.getSymbolAtLocation(node);
      const isNonSourceDeclaration = symbol?.getDeclarations()?.some(
        (declaration) =>
          !path.resolve(declaration.getSourceFile().fileName)
            .startsWith(`${productionRoot}${path.sep}`),
      ) ?? false;
      if (isNonSourceDeclaration) {
        found = true;
        return;
      }
    }
    if (
      ts.isImportDeclaration(node)
      && ts.isStringLiteral(node.moduleSpecifier)
      && node.moduleSpecifier.text === 'node:process'
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return found;
}

const modules = collectSourceModules(sourceRoot);
const enginePackageModules = collectSourceModules(
  enginePackageSourceRoot,
  enginePackageSourceRoot,
);
const baselinePackageModules = collectSourceModules(
  baselinePackageSourceRoot,
  baselinePackageSourceRoot,
);
const clientPackageModules = collectSourceModules(
  clientPackageSourceRoot,
  clientPackageSourceRoot,
);
const templateExampleModules = collectSourceModules(
  templateExampleSourceRoot,
  templateExampleSourceRoot,
);
const moduleByPath = new Map(modules.map((module) => [
  module.relativePath,
  module,
]));
const graph = localImportGraph(modules);
const enginePackageGraph = localImportGraph(enginePackageModules);
const baselinePackageGraph = localImportGraph(baselinePackageModules);
const clientPackageGraph = localImportGraph(clientPackageModules);
const engineTypeScriptConfiguration = ts.readConfigFile(
  path.join(enginePackageRoot, 'tsconfig.build.json'),
  ts.sys.readFile,
);
if (engineTypeScriptConfiguration.error !== undefined) {
  throw new Error(ts.flattenDiagnosticMessageText(
    engineTypeScriptConfiguration.error.messageText,
    '\n',
  ));
}
const parsedEngineConfiguration = ts.parseJsonConfigFileContent(
  engineTypeScriptConfiguration.config,
  ts.sys,
  enginePackageRoot,
);
const engineTypeScriptProgram = ts.createProgram(
  parsedEngineConfiguration.fileNames,
  parsedEngineConfiguration.options,
);
const engineTypeScriptChecker = engineTypeScriptProgram.getTypeChecker();
const primitiveSyncCommandKinds = collectPrimitiveSyncCommandKinds(
  engineTypeScriptProgram,
  engineTypeScriptChecker,
);
const primitiveSyncCommandPrefixes = [
  'APPLY_',
  ...[...primitiveSyncCommandKinds].map((kind) =>
    `${kind.split('_')[0]!}_`),
];

beforeAll(() => {
  execFileSync(
    process.execPath,
    [path.join(repositoryRoot, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json'],
    {
      cwd: repositoryRoot,
      stdio: 'pipe',
      timeout: 60_000,
    },
  );
}, 60_000);

describe('package exports', () => {
  it('publishes the Engine package through its root only', () => {
    const manifest = JSON.parse(readFileSync(
      path.join(enginePackageRoot, 'package.json'),
      'utf8',
    )) as { exports: Record<string, unknown> };

    expect(Object.keys(manifest.exports)).toEqual(['.']);
  });

  it('publishes the Baseline package through its root only', () => {
    const manifest = JSON.parse(readFileSync(
      path.join(baselinePackageRoot, 'package.json'),
      'utf8',
    )) as { exports: Record<string, unknown> };

    expect(Object.keys(manifest.exports)).toEqual(['.']);
  });

  it('keeps the HR/Learning Client Project private', () => {
    const manifest = JSON.parse(readFileSync(
      path.join(clientPackageRoot, 'package.json'),
      'utf8',
    )) as { exports: Record<string, unknown>; private?: boolean };

    expect(manifest.private).toBe(true);
    expect(Object.keys(manifest.exports)).toEqual(['.']);
  });

  it('keeps the repository runtime private and non-packagable as an API', () => {
    const manifest = JSON.parse(readFileSync(
      path.join(repositoryRoot, 'package.json'),
      'utf8',
    )) as Record<string, unknown>;

    expect(manifest.private).toBe(true);
    expect(manifest.exports).toBeUndefined();
    expect(manifest.main).toBeUndefined();
    expect(manifest.types).toBeUndefined();
    expect(manifest.bundleDependencies).toBeUndefined();
  });

  it('wires the canonical Example template consistency gate', () => {
    const manifest = JSON.parse(readFileSync(
      path.join(repositoryRoot, 'package.json'),
      'utf8',
    )) as { scripts: Readonly<Record<string, string>> };

    expect(manifest.scripts['template:check'])
      .toBe('node scripts/template-source-check.mjs');
    expect(manifest.scripts['architecture:check'])
      .toMatch(/^npm run template:check(?: && |$)/);
  });

  it('wires packed package validation without publishing', () => {
    const rootManifest = JSON.parse(readFileSync(
      path.join(repositoryRoot, 'package.json'),
      'utf8',
    )) as { scripts: Readonly<Record<string, string>> };
    const workflow = readFileSync(
      path.join(
        repositoryRoot,
        '.github/workflows/package-validation.yml',
      ),
      'utf8',
    );

    expect(rootManifest.scripts['package:smoke'])
      .toBe('node scripts/package-smoke.ts');
    expect(rootManifest.scripts.test).toContain(
      "--exclude 'src/__tests__/package-*.test.ts'",
    );
    expect(rootManifest.scripts['test:run']).toContain(
      "--exclude 'src/__tests__/package-*.test.ts'",
    );
    expect(rootManifest.scripts['test:run']).toContain('--maxWorkers=1');
    expect(rootManifest.scripts['test:package']).toBe(
      "MOCK_OUTBOUND=true vitest run --maxWorkers=1 " +
      'src/__tests__/package-install.e2e.test.ts ' +
      'src/__tests__/package-boundaries.test.ts',
    );
    expect(workflow).toContain("node-version: ['22', '24', '26']");
    expect(workflow).toContain('actions/checkout@v7');
    expect(workflow).toContain('actions/setup-node@v7');
    expect(workflow).toContain('npm run package:smoke');
    expect(workflow).toContain('npm run lint');
    expect(workflow).toContain('npm run type-check');
    expect(workflow).toContain('npm run architecture:check');
    expect(workflow).toContain('MOCK_OUTBOUND=true npm run test:run');
    expect(workflow).not.toContain('npm run test:run -- --maxWorkers=1');
    expect(workflow).toContain('npm run test:e2e');
    expect(workflow).toContain(
      'MOCK_OUTBOUND=true npm run test:package',
    );
    expect(workflow).not.toMatch(/npm\s+(?:publish|dist-tag)/);
  });

  it('keeps primitive Sync command types off the Engine package root', () => {
    const engineIndex = readFileSync(
      path.join(enginePackageSourceRoot, 'index.ts'),
      'utf8',
    );
    const primitiveCommandTypes = [
      'ApplySyncContributionCommand',
      'ApplySyncContributionCommandKind',
      'BeginReconciliationCommand',
      'CompleteReconciliationCommand',
      'CompleteSyncClaimCommand',
      'SyncPersistenceBootstrapCommand',
      'SyncPersistenceLifecycleCommand',
      'SyncPersistenceCommand',
      'ImmediateSyncPersistenceCommand',
      'ImmediateSyncBootstrapCommand',
    ];

    expect(primitiveCommandTypes.filter((name) =>
      new RegExp(`\\b${name}\\b`).test(engineIndex)
    )).toEqual([]);
  });

  it('keeps synchronous APP persistence callbacks off the public roots', () => {
    const engineIndex = readFileSync(
      path.join(enginePackageSourceRoot, 'index.ts'),
      'utf8',
    );
    const legacyPersistenceNames = [
      'EntityPersistenceDatabase',
      'createEntityPersistenceContribution',
      'emptyEntityPersistenceContribution',
      'runEntityPersistenceMigrations',
    ];

    expect(legacyPersistenceNames.filter((name) =>
      new RegExp(`\\b${name}\\b`).test(engineIndex)
    )).toEqual([]);
    const clientViolations = clientPackageModules
      .filter(({ contents }) =>
        legacyPersistenceNames.some((name) =>
          new RegExp(`\\b${name}\\b`).test(contents)))
      .map(({ relativePath }) => relativePath);
    expect(clientViolations).toEqual([]);
  });

});

describe('launch contracts', () => {
  it('loads the repository env file from every npm launch surface', () => {
    const rootManifest = JSON.parse(readFileSync(
      path.join(repositoryRoot, 'package.json'),
      'utf8',
    )) as { scripts: Readonly<Record<string, string>> };
    const clientManifest = JSON.parse(readFileSync(
      path.join(clientPackageRoot, 'package.json'),
      'utf8',
    )) as { scripts: Readonly<Record<string, string>> };

    expect({
      dev: rootManifest.scripts.dev,
      start: rootManifest.scripts.start,
      sync: clientManifest.scripts.sync,
    }).toEqual({
      dev: 'node --watch --env-file-if-exists=.env src/server.ts',
      start: 'node --env-file-if-exists=.env dist/server.js',
      sync: 'node --env-file-if-exists=../../.env dist/cli/bootstrap.js',
    });
  });

  it('keeps env-file discovery outside reusable production modules', () => {
    const forbiddenEnvFileReference =
      /--env-file(?:-if-exists)?|['"`](?:[^'"`]*[/\\])?\.env(?:\.[^'"`]*)?['"`]|\bloadEnvFile\s*\(/;
    const forbiddenDotenvImport =
      /^(?:dotenv|@dotenvx\/[^/]+)(?:\/|$)/;
    const violations = [
      ...enginePackageModules,
      ...clientPackageModules,
    ].flatMap(({ relativePath, contents, imports }) => [
      ...(forbiddenEnvFileReference.test(contents)
        ? [`${relativePath} contains env-file discovery`]
        : []),
      ...imports.filter((specifier) => forbiddenDotenvImport.test(specifier))
        .map((specifier) => `${relativePath} imports ${specifier}`),
    ]);

    expect(violations).toEqual([]);
  });
});

describe('architecture boundaries', () => {
  it('keeps runtime bootstrap independent of the SQLite adapter', () => {
    const bootstrap = enginePackageModules.find(
      (module) => module.relativePath === 'engine-bootstrap.ts',
    );

    expect(bootstrap?.imports).toContain(
      './domain/database-connection-port.js',
    );
    expect(bootstrap?.imports).not.toContain(
      './persistence/sqlite-app-persistence.js',
    );
  });

  it('keeps Engine APP Persistence composition on focused modules', () => {
    const modulesByPath = new Map(
      enginePackageModules.map((module) => [module.relativePath, module]),
    );
    const productionConsumers = enginePackageModules.filter(
      (module) =>
        module.relativePath !== 'persistence/database.ts',
    );

    const facadeViolations = productionConsumers.flatMap((module) => {
      return module.imports.some((specifier) =>
        resolveImport(module.relativePath, specifier) ===
          'persistence/database.ts')
        ? [`${module.relativePath} imports the persistence database facade`]
        : [];
    });
    expect(facadeViolations).toEqual([]);

    for (const relativePath of [
      'engine-bootstrap.ts',
      'workers/worker-runtime.ts',
    ]) {
      expect(
        modulesByPath.get(relativePath)?.imports.some((specifier) =>
          specifier.endsWith('/persistence/app-persistence.js')
          || specifier === './persistence/app-persistence.js'),
        relativePath,
      ).toBe(true);
    }
    for (const relativePath of ['index.ts']) {
      expect(
        modulesByPath.get(relativePath)?.imports.some((specifier) =>
          specifier.endsWith('/persistence/index.js')
          || specifier === './persistence/index.js'),
        relativePath,
      ).toBe(true);
    }
    for (const relativePath of [
      'engine-runtime.ts',
      'workers/worker-app-database.ts',
    ]) {
      expect(
        modulesByPath.get(relativePath)?.imports.some((specifier) =>
          specifier.endsWith('/persistence/app-persistence-contract.js')),
        relativePath,
      ).toBe(true);
    }
    for (const relativePath of [
      'workers/action-delivery-worker.ts',
      'workers/cleanup-worker.ts',
      'workers/processing-worker.ts',
      'workers/sync-schedule-worker.ts',
    ]) {
      const imports = modulesByPath.get(relativePath)?.imports ?? [];
      expect(imports, relativePath).toContain('./worker-runtime.js');
      expect(
        imports.some((specifier) =>
          specifier.endsWith('/persistence/app-persistence.js')
          || specifier.endsWith('/persistence/index.js')
          || specifier === '../persistence/app-persistence.js'
          || specifier === '../persistence/index.js'),
        relativePath,
      ).toBe(false);
    }
  });

  it('keeps the APP Persistence database facade export-only', () => {
    const facadePath = path.join(
      enginePackageSourceRoot,
      'persistence/database.ts',
    );
    const sourceFile = ts.createSourceFile(
      facadePath,
      readFileSync(facadePath, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );

    expect(sourceFile.statements.filter(
      (statement) => !ts.isExportDeclaration(statement),
    ).map((statement) => statement.getText(sourceFile))).toEqual([]);
  });

  it('keeps entity persistence contracts behind a persistence-local facade', () => {
    const canonicalContract = 'contracts/entity-persistence.ts';
    const localFacade = 'persistence/contracts/entity-persistence.ts';
    const protectedTypes = new Set([
      'AsyncEntityPersistenceDatabase',
      'AsyncEntityPersistenceSession',
    ]);
    const isCanonicalContractReference = (
      relativePath: string,
      specifier: string,
    ): boolean => resolveImport(relativePath, specifier) === canonicalContract;
    const staticString = (node: ts.Node | undefined): string | undefined =>
      node !== undefined
      && (
        ts.isStringLiteral(node)
        || ts.isNoSubstitutionTemplateLiteral(node)
      )
        ? node.text
        : undefined;
    const persistenceModules = enginePackageModules.filter((module) =>
      module.relativePath.startsWith('persistence/'));

    const directImportViolations = persistenceModules.flatMap((module) => {
      if (module.relativePath === localFacade) return [];
      const sourceFile = ts.createSourceFile(
        module.relativePath,
        module.contents,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
      );

      return sourceFile.statements.flatMap((statement) => {
        if (
          (!ts.isImportDeclaration(statement)
            && !ts.isExportDeclaration(statement))
          || statement.moduleSpecifier === undefined
          || !ts.isStringLiteral(statement.moduleSpecifier)
          || !isCanonicalContractReference(
            module.relativePath,
            statement.moduleSpecifier.text,
          )
        ) {
          return [];
        }

        if (ts.isImportDeclaration(statement)) {
          if (statement.importClause === undefined) {
            return [
              `${module.relativePath} side-effect imports the canonical contract`,
            ];
          }
          const bindings = statement.importClause.namedBindings;
          if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
            return [
              `${module.relativePath} imports the canonical contract namespace`,
            ];
          }
          if (
            bindings === undefined
            || !ts.isNamedImports(bindings)
          ) {
            return [];
          }
          return bindings.elements
            .map((element) =>
              element.propertyName?.text ?? element.name.text)
            .filter((name) => protectedTypes.has(name))
            .map((name) =>
              `${module.relativePath} imports ${name} from the canonical contract`);
        }

        if (
          statement.exportClause === undefined
          || !ts.isNamedExports(statement.exportClause)
        ) {
          return [
            `${module.relativePath} re-exports the canonical contract namespace`,
          ];
        }
        return statement.exportClause.elements
          .map((element) =>
            element.propertyName?.text ?? element.name.text)
          .filter((name) => protectedTypes.has(name))
          .map((name) =>
            `${module.relativePath} re-exports ${name} from the canonical contract`);
      });
    });

    const nonDeclarationImportViolations = persistenceModules.flatMap(
      (module) => {
        if (module.relativePath === localFacade) return [];
        const sourceFile = ts.createSourceFile(
          module.relativePath,
          module.contents,
          ts.ScriptTarget.Latest,
          true,
          ts.ScriptKind.TS,
        );
        const violations: string[] = [];
        const inspect = (node: ts.Node): void => {
          let specifier: string | undefined;
          if (
            ts.isImportTypeNode(node)
            && ts.isLiteralTypeNode(node.argument)
          ) {
            specifier = staticString(node.argument.literal);
          } else if (
            ts.isImportEqualsDeclaration(node)
            && ts.isExternalModuleReference(node.moduleReference)
            && node.moduleReference.expression !== undefined
          ) {
            specifier = staticString(node.moduleReference.expression);
          } else if (
            ts.isCallExpression(node)
            && node.expression.kind === ts.SyntaxKind.ImportKeyword
          ) {
            specifier = staticString(node.arguments[0]);
          }

          if (
            specifier !== undefined
            && isCanonicalContractReference(module.relativePath, specifier)
          ) {
            violations.push(
              `${module.relativePath} references the canonical contract through ${ts.SyntaxKind[node.kind]}`,
            );
          }
          ts.forEachChild(node, inspect);
        };
        inspect(sourceFile);
        return violations;
      },
    );

    expect([
      ...directImportViolations,
      ...nonDeclarationImportViolations,
    ]).toEqual([]);

    const facade = persistenceModules.find(
      (module) => module.relativePath === localFacade,
    );
    expect(facade).toBeDefined();
    const facadeSource = ts.createSourceFile(
      localFacade,
      facade?.contents ?? '',
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    expect(facadeSource.statements).toHaveLength(1);
    const facadeExports = facadeSource.statements.filter(
      ts.isExportDeclaration,
    );
    expect(facadeExports).toHaveLength(1);
    expect(facadeExports[0]?.isTypeOnly).toBe(true);
    expect(
      facadeExports[0]?.moduleSpecifier
        && ts.isStringLiteral(facadeExports[0].moduleSpecifier)
        && resolveImport(
          localFacade,
          facadeExports[0].moduleSpecifier.text,
        ),
    ).toBe(canonicalContract);
    expect(
      facadeExports[0]?.exportClause
        && ts.isNamedExports(facadeExports[0].exportClause)
        ? facadeExports[0].exportClause.elements.map((element) =>
          element.propertyName?.text ?? element.name.text)
        : [],
    ).toEqual([...protectedTypes]);
    expect(
      enginePackageModules.find((module) => module.relativePath === 'index.ts')
        ?.imports.some((specifier) =>
          specifier.includes('persistence/contracts/entity-persistence')),
    ).toBe(false);
  });

  it('keeps the APP Persistence graph acyclic and locally removable', () => {
    const modulesByPath = new Map(
      enginePackageModules.map((module) => [module.relativePath, module]),
    );
    const graph = localImportGraph(enginePackageModules);
    const contract = modulesByPath.get(
      'persistence/app-persistence-contract.ts',
    );
    const composition = modulesByPath.get(
      'persistence/app-persistence.ts',
    );
    const sqliteAdapter = modulesByPath.get(
      'persistence/sqlite-app-persistence.ts',
    );
    const facade = modulesByPath.get('persistence/database.ts');
    const dialectAdapters = [
      'persistence/sqlite-app-persistence.ts',
      'persistence/postgres-app-persistence.ts',
      'persistence/mysql-app-persistence.ts',
    ];

    expect(contract?.imports).not.toContain(
      './app-persistence.js',
    );
    expect(composition?.imports).not.toContain('./database.js');
    expect(sqliteAdapter?.imports).not.toContain('./app-persistence.js');
    expect(dialectAdapters.flatMap((relativePath) =>
      modulesByPath.get(relativePath)?.imports.filter(
        (specifier) =>
          specifier === './app-persistence.js' ||
          specifier === './database.js',
      ) ?? [],
    )).toEqual([]);
    expect(composition?.imports).toEqual(expect.arrayContaining([
      './app-persistence-contract.js',
      './postgres-app-persistence.js',
      './mysql-app-persistence.js',
      './sqlite-app-persistence.js',
    ]));

    const contractReachable = reachableModules(
      contract?.relativePath ?? '',
      graph,
    );
    const adapterReachable = dialectAdapters.flatMap((relativePath) =>
      reachableModules(relativePath, graph),
    );
    const compositionReachable = reachableModules(
      composition?.relativePath ?? '',
      graph,
    );
    const upperLayers = [
      composition?.relativePath,
      facade?.relativePath,
    ].filter((entry): entry is string => entry !== undefined);
    const topLayers = [
      facade?.relativePath,
    ].filter((entry): entry is string => entry !== undefined);

    expect(contractReachable.filter((relativePath) =>
      [...dialectAdapters, ...upperLayers].includes(relativePath),
    )).toEqual([]);
    expect(adapterReachable.filter((relativePath) =>
      upperLayers.includes(relativePath),
    )).toEqual([]);
    expect(compositionReachable.filter((relativePath) =>
      topLayers.includes(relativePath),
    )).toEqual([]);

    const focusedGraph = localImportGraph(enginePackageModules);
    const focusedModulePaths = new Set(
      enginePackageModules
        .filter((module) =>
          module.relativePath.startsWith('persistence/'))
        .map((module) => module.relativePath),
    );
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (relativePath: string): void => {
      if (visited.has(relativePath)) return;
      visiting.add(relativePath);
      for (const dependency of focusedGraph.get(relativePath) ?? []) {
        if (!focusedModulePaths.has(dependency)) continue;
        expect(
          visiting.has(dependency),
          `${relativePath} -> ${dependency} closes a persistence cycle`,
        ).toBe(false);
        visit(dependency);
      }
      visiting.delete(relativePath);
      visited.add(relativePath);
    };
    for (const relativePath of focusedModulePaths) visit(relativePath);
  });

  it('keeps APP persistence contracts dialect-neutral', () => {
    const persistenceRoot = path.join(
      enginePackageSourceRoot,
      'persistence',
    );
    const contractSource = readFileSync(
      path.join(persistenceRoot, 'app-persistence-contract.ts'),
      'utf8',
    );
    const implementations = [
      'remote-app-persistence.ts',
      'postgres-app-persistence.ts',
      'mysql-app-persistence.ts',
      'remote-app-persistence-execution-contract.ts',
      'postgres-app-persistence-execution.ts',
      'mysql-app-persistence-execution.ts',
      'remote-sync-persistence.ts',
      'remote-values.ts',
    ];

    expect(contractSource).not.toMatch(/better-sqlite3/u);
    expect(contractSource).not.toMatch(
      /from ['"]\.\/(?:database|sqlite-tar-repository)\.js['"]/u,
    );
    expect(readFileSync(
      path.join(persistenceRoot, 'database.ts'),
      'utf8',
    )).toMatch(/from ['"]\.\/app-persistence-contract\.js['"]/u);
    const sqliteImplementation = readFileSync(
      path.join(persistenceRoot, 'sqlite-app-persistence.ts'),
      'utf8',
    );
    expect(sqliteImplementation).toMatch(
      /from ['"]\.\/app-persistence-contract\.js['"]/u,
    );
    expect(sqliteImplementation).toMatch(
      /export function initializeDatabase/u,
    );
    expect(sqliteImplementation).toMatch(
      /export function createSqliteAsyncAppPersistence/u,
    );
    expect(sqliteImplementation).not.toMatch(
      /from ['"]\.\/database\.js['"]/u,
    );

    for (const implementation of implementations) {
      const source = readFileSync(
        path.join(persistenceRoot, implementation),
        'utf8',
      );
      expect(source, implementation).toMatch(
        /from ['"]\.\/app-persistence-contract\.js['"]/u,
      );
      expect(source, implementation).not.toMatch(
        /from ['"]\.\/(?:database|sqlite-tar-repository)\.js['"]/u,
      );
    }
  });

  it('keeps broad SQL translation out of shared APP and Sync persistence', () => {
    const persistenceRoot = path.join(
      enginePackageSourceRoot,
      'persistence',
    );
    const adapterModules = [
      'sqlite-app-persistence.ts',
      'postgres-app-persistence-execution.ts',
      'mysql-app-persistence-execution.ts',
      'postgres-sync-storage-queries.ts',
      'mysql-sync-storage-queries.ts',
    ];
    const persistenceModules =
      collectSourceModules(persistenceRoot, persistenceRoot);
    const sharedPersistenceModules = persistenceModules.filter((module) =>
      !adapterModules.includes(module.relativePath) &&
      !module.relativePath.startsWith('migrations/') &&
      module.relativePath !== 'database.ts' &&
      module.relativePath !== 'sqlite-tar-repository.ts');

    for (const module of sharedPersistenceModules) {
      expect(module.contents, module.relativePath).not.toMatch(
        /\b(?:(?:mysql|postgres)Sql|translate(?:\w+)?Sql|rewrite(?:\w+)?Sql)\b/u,
      );
      expect(
        hasDialectSqlBranch(module.contents),
        module.relativePath,
      ).toBe(false);
      expect(
        hasDisallowedSharedSqlReplacement(module.contents),
        module.relativePath,
      ).toBe(false);
    }

    for (const module of adapterModules) {
      const contents = readFileSync(
        path.join(persistenceRoot, module),
        'utf8',
      );
      expect(contents, module).not.toMatch(
        /\btranslate(?:Postgres|Mysql)(?:App|RemoteRuntime)Sql\b/u,
      );
    }

    expect(hasDisallowedSharedSqlReplacement(`
      function adaptRenamedSql(sql: string): string {
        return sql.replaceAll('excluded.status', 'VALUES(status)');
      }
    `)).toBe(true);
  });

  it('pins Baseline to the exact matching Engine version', () => {
    const engineManifest = JSON.parse(readFileSync(
      path.join(enginePackageRoot, 'package.json'),
      'utf8',
    )) as { version: string };
    const baselineManifest = JSON.parse(readFileSync(
      path.join(baselinePackageRoot, 'package.json'),
      'utf8',
    )) as {
      dependencies: Readonly<Record<string, string>>;
      version: string;
    };

    expect(baselineManifest.version).toBe(engineManifest.version);
    expect(baselineManifest.dependencies['@niceandjunky/bridgekit-engine'])
      .toBe(engineManifest.version);
    expect(Object.keys(baselineManifest.dependencies).sort()).toEqual([
      '@niceandjunky/bridgekit-engine',
      'better-sqlite3',
      'mysql2',
      'pg',
    ]);
  });

  it('keeps Baseline independent of Client Business and Vendor Drivers', () => {
    const forbiddenBareImport =
      /^(?:bridgekit(?:\/|$)|@niceandjunky\/bridgekit(?:\/|$|-example(?:\/|$))|src\/(?:systems|drivers|adapters)|(?:systems|drivers|adapters)\/)/;
    const vendorPattern =
      /Cornerstone|Zellis|Learning|HR|employeeId|learning\.|hr\.|systems\//;
    const violations = baselinePackageModules.flatMap(
      ({ relativePath, contents, imports }) => [
        ...(vendorPattern.test(contents)
          ? [`${relativePath} contains client or vendor concepts`]
          : []),
        ...imports.flatMap((specifier) =>
          forbiddenBareImport.test(specifier)
            ? [`${relativePath} -> ${specifier}`]
            : []),
      ],
    );

    expect(violations).toEqual([]);
  });

  it('keeps removed root shims from reappearing', () => {
    const duplicateImplementations = modules
      .filter(({ relativePath }) =>
        relativePath === 'drivers/sqlite/sqlite-driver.ts'
        || relativePath.startsWith('drivers/api/'))
      .map(({ relativePath }) => relativePath);
    const removedShimPaths = ['index.ts', 'engine/index.ts'];

    expect(duplicateImplementations).toEqual([]);
    expect(removedShimPaths.filter((shim) => moduleByPath.has(shim)))
      .toEqual([]);
  });

  it('keeps the Engine contract package independent of Client Business and Vendor Drivers', () => {
    const forbiddenBareImport =
      /^(?:bridgekit(?:\/|$)|@niceandjunky\/bridgekit(?:\/|$)|src\/(?:systems|drivers|adapters)|(?:systems|drivers|adapters)\/)/;
    const violations = enginePackageModules.flatMap(
      ({ relativePath, imports }) => imports.flatMap((specifier) => {
        if (!specifier.startsWith('.')) {
          return forbiddenBareImport.test(specifier)
            ? [`${relativePath} -> ${specifier}`]
            : [];
        }
        const resolved = path.resolve(
          enginePackageSourceRoot,
          path.posix.dirname(relativePath),
          specifier.replace(/\.js$/, '.ts'),
        );
        return resolved.startsWith(`${enginePackageSourceRoot}${path.sep}`)
          ? []
          : [`${relativePath} -> ${specifier}`];
      }),
    );

    expect(violations).toEqual([]);
  });

  it('keeps Client Business and Vendors on Engine and Baseline package roots', () => {
    const forbiddenBareImports =
      /^(?:bridgekit(?:\/|$)|@niceandjunky\/bridgekit(?:\/|$|-example(?:\/|$)|-(?:engine|baseline)\/)|src\/(?:systems|drivers)|(?:systems|drivers)\/|(?:packages|apps)\/)/;
    const violations = clientPackageModules.flatMap(
      ({ relativePath, imports }) => imports.flatMap((specifier) => {
        if (!specifier.startsWith('.')) {
          return forbiddenBareImports.test(specifier)
            ? [`${relativePath} -> ${specifier}`]
            : [];
        }
        const resolved = path.resolve(
          clientPackageSourceRoot,
          path.posix.dirname(relativePath),
          specifier.replace(/\.js$/, '.ts'),
        );
        return resolved.startsWith(`${clientPackageSourceRoot}${path.sep}`)
          ? []
          : [`${relativePath} -> ${specifier}`];
      }),
    );

    expect(violations).toEqual([]);
  });

  it('keeps DatabaseConnection out of Client and worker seams', () => {
    const hostPersistenceRoots = [
      'systems/app/entity-persistence.ts',
      'systems/app/migrations/',
    ];
    const clientSeams = clientPackageModules.filter(({ relativePath }) =>
      relativePath.startsWith('systems/')
      && !hostPersistenceRoots.some((root) =>
        relativePath.startsWith(root)));
    const workerSeams = enginePackageModules.filter(({ relativePath }) =>
      relativePath.startsWith('workers/')
      || relativePath.includes('worker-contribution'));
    const violations = [...clientSeams, ...workerSeams]
      .filter(({ contents }) => /\bDatabaseConnection\b/.test(contents))
      .map(({ relativePath }) => relativePath);

    expect(violations).toEqual([]);
  });

  it('keeps Client Sync contributions on semantic effects', () => {
    const contributionModules = clientPackageModules.filter(
      ({ contents }) => contents.includes('defineSyncPersistenceContribution'),
    );
    const primitiveCommandImports =
      /import[\s\S]*?\b(?:\w*Sync\w*Command|\w*PersistenceCommand)\b[\s\S]*?from\s+['"]@niceandjunky\/bridgekit-engine['"]/;
    const violations = contributionModules
      .flatMap(({ relativePath, contents }) => [
        ...(primitiveCommandImports.test(contents)
          ? [`${relativePath} imports a primitive Sync command type`]
          : []),
        ...(hasPrimitiveSyncContributionDispatch(contents)
          ? [`${relativePath} emits a primitive Sync command`]
          : []),
      ]);

    expect(violations).toEqual([]);
  });

  it('detects aliased and raw primitive Sync contribution dispatch', () => {
    const samples = [
      `
        defineSyncPersistenceContribution({
          kind: 'APPLY_SYNC_PROCESS_CONTRIBUTION',
        });
      `,
      `
        const { applyContribution } = sync;
        applyContribution('APPLY_SYNC_PROCESS_CONTRIBUTION');
      `,
      `const command = { kind: 'COMPLETE_SYNC_CLAIM' };`,
      `const command = { kind: \`APPLY_CUSTOM_COMMAND\` };`,
    ];

    expect(samples.map(hasPrimitiveSyncContributionDispatch)).toEqual([
      false,
      true,
      true,
      true,
    ]);
    expect([...primitiveSyncCommandKinds].filter((kind) =>
      !hasPrimitiveSyncContributionDispatch(
        `const command = { kind: '${kind}' };`,
      )
    )).toEqual([]);
  });

  it('does not expose a generic Sync command executor', () => {
    const syncPersistenceSource = readFileSync(
      syncPersistenceContractPath,
      'utf8',
    );
    const moduleStart = syncPersistenceSource.indexOf(
      'export interface SyncPersistenceModule {',
    );
    const moduleEnd = syncPersistenceSource.indexOf(
      'export interface SyncPersistenceConnection {',
      moduleStart,
    );
    const publicModule = syncPersistenceSource.slice(moduleStart, moduleEnd);

    expect(moduleStart).toBeGreaterThan(-1);
    expect(moduleEnd).toBeGreaterThan(moduleStart);
    expect(publicModule).not.toMatch(
      /\b(?:execute|executeCommand|applyCommand|applyContribution|command)\s*\(/,
    );
  });

  it('keeps Sync worker callbacks on the focused persistence seam', () => {
    const workerPath = path.join(
      enginePackageSourceRoot,
      'workers/sync-schedule-worker.ts',
    );
    const workerSource = readFileSync(workerPath, 'utf8');

    expect(workerSource).not.toMatch(
      /LegacySync(?:Claim|Bootstrap)Processor|adaptSync(?:Claim|Bootstrap)Processor/,
    );
    expect(workerSource).not.toContain(
      '/** @deprecated Temporary compatibility for broad callback registrations. */',
    );
  });

  it('keeps SQLite Sync Persistence on its canonical module', () => {
    const obsoletePaths = enginePackageModules
      .filter(({ relativePath, contents }) =>
        relativePath === 'persistence/legacy-sync-schedule.ts'
        || contents.includes('LegacySyncSchedulePersistence'))
      .map(({ relativePath }) => relativePath);

    expect(obsoletePaths).toEqual([]);
  });

  it('keeps Schedule Runtime on Sync Persistence operations', () => {
    const scheduleModules = enginePackageModules.filter(({ relativePath }) =>
      relativePath === 'sync/schedule.ts'
      || relativePath === 'sync/async-schedule.ts');
    const violations = scheduleModules.flatMap(
      ({ relativePath, contents }) => [
        ...(
          /\b(?:prepare|execute|transaction)\s*\(|getSelectedSyncStorageCapabilities|InternalSyncSchedulePersistence/.test(
            contents,
          )
            ? [relativePath]
            : []),
      ],
    );

    expect(scheduleModules.map(({ relativePath }) => relativePath).sort())
      .toEqual(['sync/async-schedule.ts', 'sync/schedule.ts']);
    expect(violations).toEqual([]);
  });

  it('keeps Engine persistence independent from Sync orchestration', () => {
    expect(enginePersistenceToSyncViolations(enginePackageModules)).toEqual([]);
  });

  it('keeps Engine Sync on the intentional persistence facade', () => {
    expect(engineSyncToPersistenceViolations(enginePackageModules)).toEqual([]);
  });

  it('keeps AppDatabaseClient on the APP persistence facade', () => {
    const appClient = enginePackageModules.find(
      ({ relativePath }) => relativePath === 'workflows/app-client.ts',
    );

    expect(appClient).toBeDefined();
    expect(appClient?.contents).toMatch(
      /from ['"]\.\.\/persistence\/index\.js['"]/u,
    );
    expect(appClient?.contents).not.toMatch(
      /from ['"]\.\.\/persistence\/(?!index\.js)[^'"]+['"]/u,
    );
    expect(appClient?.contents).not.toContain('getEngineIdentityState');
    expect(appClient?.contents).not.toContain('EntityPersistenceRegistry');
  });

  it('keeps non-HTTP workflow execution outside webhooks', () => {
    const modulePaths = enginePackageModules.map(
      ({ relativePath }) => relativePath,
    );

    expect(modulePaths).toEqual(expect.arrayContaining([
      'workflows/action-delivery.ts',
      'workflows/app-client.ts',
      'workflows/trigger-processor.ts',
    ]));
    expect(modulePaths.filter((relativePath) =>
      relativePath.startsWith('webhooks/')
      && (
        relativePath.endsWith('/action-delivery.ts')
        || relativePath.endsWith('/app-client.ts')
        || relativePath.endsWith('/trigger-processor.ts')
      ))).toEqual([]);
  });

  it('removes obsolete Engine Sync transition shims', () => {
    const obsoleteModules = [
      'sync/bootstrap-pairing.ts',
      'sync/bootstrap-proposal-acceptance.ts',
      'sync/schedule-recurrence.ts',
    ];
    const remainingModules = enginePackageModules
      .map(({ relativePath }) => relativePath)
      .filter((relativePath) => obsoleteModules.includes(relativePath));

    expect(remainingModules).toEqual([]);
  });

  it.each([
    ['static', `import { value } from '../sync/private.js';`],
    ['type-only', `import type { Value } from '../sync/private.js';`],
    ['re-export', `export * from '../sync/private.js';`],
    ['dynamic', `type Value = import('../sync/private.js').Value;`],
  ])(
    'detects a %s Engine persistence to Sync import',
    (_kind, source) => {
      const violations = enginePersistenceToSyncViolations([{
        relativePath: 'persistence/example.ts',
        contents: source,
        imports: extractImports(source),
      }]);

      expect(violations).toEqual([
        'persistence/example.ts -> sync/private.ts',
      ]);
    },
  );

  it.each([
    ['static', `import { value } from '../persistence/private.js';`],
    ['type-only', `import type { Value } from '../persistence/private.js';`],
    ['re-export', `export * from '../persistence/private.js';`],
    ['dynamic', `type Value = import('../persistence/private.js').Value;`],
  ])(
    'detects a %s Engine Sync deep persistence import',
    (_kind, source) => {
      const violations = engineSyncToPersistenceViolations([{
        relativePath: 'sync/example.ts',
        contents: source,
        imports: extractImports(source),
      }]);

      expect(violations).toEqual([
        'sync/example.ts -> persistence/private.ts',
      ]);
    },
  );

  it('allows Engine Sync imports from the persistence facade', () => {
    const source = `import type { Value } from '../persistence/index.js';`;

    expect(engineSyncToPersistenceViolations([{
      relativePath: 'sync/example.ts',
      contents: source,
      imports: extractImports(source),
    }])).toEqual([]);
  });

  it('contracts the APP Sync facade to Sync Persistence', () => {
    const contractPath = path.join(
      enginePackageSourceRoot,
      'persistence/app-persistence-contract.ts',
    );
    const contractSource = readFileSync(contractPath, 'utf8');

    expect(contractSource).not.toContain('InternalSyncSchedulePersistence');
    expect(contractSource).not.toMatch(
      /\blockSyncSchedule\s*\(/,
    );
    expect(contractSource).toMatch(
      /readonly sync: SyncPersistenceModule;/,
    );
    expect(contractSource).toMatch(
      /readonly sync: AsyncPersistenceModule<SyncPersistenceModule>;/,
    );
  });

  it('keeps Cornerstone Drivers on the Baseline transport seam', () => {
    const expectedBaselineConsumers = [
      'drivers/cornerstone/learning-client.ts',
      'drivers/cornerstone/learning-employee-source.ts',
      'drivers/cornerstone/learning-sqlite-driver.ts',
    ];
    const modulesByPath = new Map(
      clientPackageModules.map((module) => [module.relativePath, module]),
    );

    expect(expectedBaselineConsumers.flatMap((relativePath) => {
      const module = modulesByPath.get(relativePath);
      return module?.imports.includes('@niceandjunky/bridgekit-baseline')
        ? []
        : [relativePath];
    })).toEqual([]);
  });

  it('enforces Engine direct and transitive package dependencies', () => {
    const engineManifest = JSON.parse(readFileSync(
      path.join(enginePackageRoot, 'package.json'),
      'utf8',
    )) as { dependencies: Readonly<Record<string, string>> };
    const allowedDependencies = [
      'better-sqlite3',
      'bree',
      'fastify',
      'zod',
    ];
    const importedPackages = [...new Set(enginePackageModules
      .flatMap(({ imports }) => imports)
      .filter((specifier) => !specifier.startsWith('.'))
      .filter((specifier) => !isBuiltin(specifier))
      .map((specifier) => specifier.startsWith('@')
        ? specifier.split('/').slice(0, 2).join('/')
        : specifier.split('/')[0]!))];
    const lock = JSON.parse(readFileSync(
      path.join(repositoryRoot, 'package-lock.json'),
      'utf8',
    )) as {
      packages: Readonly<Record<string, {
        dependencies?: Readonly<Record<string, string>>;
        optionalDependencies?: Readonly<Record<string, string>>;
      }>>;
    };
    const forbiddenPackage =
      /^(?:bridgekit|@niceandjunky\/bridgekit$|.*(?:client-business|bridgekit-baseline|cornerstone|zellis|hr-system|learning-system))/;
    const visited = new Set<string>();
    const pending = Object.keys(engineManifest.dependencies);
    const transitiveForbidden: string[] = [];

    while (pending.length > 0) {
      const dependency = pending.pop()!;
      if (visited.has(dependency)) continue;
      visited.add(dependency);
      if (forbiddenPackage.test(dependency)) {
        transitiveForbidden.push(dependency);
      }
      const packageEntry = lock.packages[`node_modules/${dependency}`];
      pending.push(...Object.keys({
        ...packageEntry?.dependencies,
        ...packageEntry?.optionalDependencies,
      }));
    }

    expect(Object.keys(engineManifest.dependencies).sort())
      .toEqual(allowedDependencies);
    expect(importedPackages.sort()).toEqual(allowedDependencies);
    expect(transitiveForbidden).toEqual([]);
  });

  it('resolves every local Engine package production import', () => {
    const modulesByPath = new Set(
      enginePackageModules.map(({ relativePath }) => relativePath),
    );
    const missing = [...enginePackageGraph.entries()]
      .flatMap(([importer, dependencies]) => dependencies
        .filter((dependency) => !modulesByPath.has(dependency))
        .map((dependency) => `${importer} -> ${dependency}`));

    expect(missing).toEqual([]);
  });

  it('resolves every local Baseline package production import', () => {
    const modulesByPath = new Set(
      baselinePackageModules.map(({ relativePath }) => relativePath),
    );
    const missing = [...baselinePackageGraph.entries()]
      .flatMap(([importer, dependencies]) => dependencies
        .filter((dependency) => !modulesByPath.has(dependency))
        .map((dependency) => `${importer} -> ${dependency}`));

    expect(missing).toEqual([]);
  });
  it('keeps engine-owned modules independent of concrete hosts and vendors', () => {
    const forbiddenHostPaths = /(?:^|\/)(?:systems|drivers|adapters)\//;
    const violations = enginePackageModules
      .flatMap(({ relativePath }) =>
        reachableModules(relativePath, enginePackageGraph)
        .filter((dependency) => forbiddenHostPaths.test(dependency))
        .map((dependency) => `${relativePath} -> ${dependency}`));

    expect(violations).toEqual([]);
  });

  it('keeps engine production modules off process globals', () => {
    const violations = enginePackageModules
      .filter(({ relativePath }) => referencesProcessGlobal(
        path.join(enginePackageSourceRoot, relativePath),
        engineTypeScriptProgram,
        engineTypeScriptChecker,
        enginePackageSourceRoot,
      ))
      .map(({ relativePath }) => relativePath);

    expect(violations).toEqual([]);
  });

  it('keeps engine production modules off client composition', () => {
    const forbiddenCompositionPaths =
      /^(?:env|systems\/(?:bootstrap|contribution|registry))\.ts$/;
    const violations = enginePackageModules
      .flatMap(({ relativePath }) =>
        reachableModules(relativePath, enginePackageGraph)
        .filter((dependency) => forbiddenCompositionPaths.test(dependency))
        .map((dependency) => `${relativePath} -> ${dependency}`));

    expect(violations).toEqual([]);
  });

  it('keeps engine implementation host-neutral', () => {
    const violations = enginePackageModules
      .filter(({ contents }) =>
        /createEmployee|updateEmployee|createPerson|loadPerson|updatePersonProjection|createEmployee|loadEmployee|updateEmployeeProjection|system-hr|entity-employee/.test(
          contents,
        ))
      .map(({ relativePath }) => relativePath);

    expect(violations).toEqual([]);
  });

  it('keeps Fastify and Bree as direct Engine-owned dependencies', () => {
    const engineManifest = JSON.parse(readFileSync(
      path.join(enginePackageRoot, 'package.json'),
      'utf8',
    )) as { dependencies: Readonly<Record<string, string>> };
    const rootManifest = JSON.parse(readFileSync(
      path.join(repositoryRoot, 'package.json'),
      'utf8',
    )) as { dependencies: Readonly<Record<string, string>> };
    const rootFrameworkImports = modules
      .flatMap(({ relativePath, imports }) => imports
        .filter((specifier) => /^(?:fastify|bree)(?:\/|$)/.test(specifier))
        .map((specifier) => `${relativePath} -> ${specifier}`));

    expect(engineManifest.dependencies).toEqual(expect.objectContaining({
      bree: expect.any(String),
      fastify: expect.any(String),
    }));
    expect(rootManifest.dependencies).not.toHaveProperty('bree');
    expect(rootManifest.dependencies).not.toHaveProperty('fastify');
    expect(rootFrameworkImports).toEqual([]);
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
    const violations = clientPackageModules
      .filter(({ relativePath }) =>
        systemBusinessRoots.some((root) => relativePath.startsWith(root)))
      .flatMap(({ relativePath }) =>
        reachableModules(relativePath, clientPackageGraph)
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
    const violations = clientPackageModules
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
    const violations = clientPackageModules
      .filter(({ relativePath }) => relativePath.startsWith('drivers/'))
      .flatMap(({ relativePath }) =>
        reachableModules(relativePath, clientPackageGraph)
          .filter((dependency) => forbiddenSystemBusiness.test(dependency))
          .map((dependency) => `${relativePath} -> ${dependency}`));

    expect(violations).toEqual([]);
  });

  it('contains no legacy API forms', () => {
    const legacyApiPattern =
      /registerCompatibility|legacyCompatibility|compatibilityActionDeliveryDriverContributions|createProcessReactionRegistry|registerAdapter\(/;
    const legacyApiModules = modules
      .filter(({ contents }) => legacyApiPattern.test(contents))
      .map(({ relativePath }) => relativePath);

    expect(legacyApiModules).toEqual([]);
  });

  it('exposes one Engine-owned polling contract across public documentation and Client composition', () => {
    const engineIndex = readFileSync(
      path.join(enginePackageSourceRoot, 'index.ts'),
      'utf8',
    );
    const canonicalPollingExports = [
      'PollingRecord',
      'PollingCheckpoint',
      'PollingPage',
      'PollingDriver',
      'NormalizedPollingDiagnostic',
    ];
    for (const exportName of canonicalPollingExports) {
      expect(engineIndex).toContain(exportName);
    }

    const obsoletePollingAliasNames = [
      'PollingDriverPage',
      'PollingDriverPageResult',
      'PollingFailure',
      'HrPollingDriver',
      'HrPollingDriverRegistry',
      'HrPollingDriverSelection',
      'PollingDriverContributionRegistration',
    ];
    const clientOwnedPollingContractNames = [
      ...canonicalPollingExports,
      ...obsoletePollingAliasNames,
    ];
    const pollingContractDeclarations =
      /\b(?:class|interface|type)\s+(\w+)\b/g;
    const obsoleteDeclarations = [
      ...clientPackageModules,
      ...templateExampleModules,
    ].flatMap(({ relativePath, contents }) => {
      const declarations = [...contents.matchAll(pollingContractDeclarations)]
        .map((match) => match[1])
        .filter((name) => clientOwnedPollingContractNames.includes(name));
      return declarations.map((name) => `${relativePath}: ${name}`);
    });

    expect(obsoleteDeclarations).toEqual([]);
    expect(obsoletePollingAliasNames.filter((name) =>
      new RegExp(`\\b${name}\\b`).test(engineIndex)
    )).toEqual([]);

    const glossary = readFileSync(
      path.join(repositoryRoot, 'GLOSSARY.md'),
      'utf8',
    );
    const pollingGuide = readFileSync(
      path.join(repositoryRoot, 'docs/technical/polling-and-sync.md'),
      'utf8',
    );
    const architectureGuide = readFileSync(
      path.join(repositoryRoot, 'docs/technical/architecture.md'),
      'utf8',
    );
    const compactPollingGuide = pollingGuide.replaceAll(/\s+/g, ' ');
    const compactArchitectureGuide = architectureGuide.replaceAll(/\s+/g, ' ');

    expect(glossary).toContain(
      '### Polling Page\n\nA checkpointed Polling Driver result',
    );
    expect(glossary).toContain(
      '### Normalized Polling Diagnostic\n\nA transport-neutral retryable or terminal signal consumed by the Engine',
    );
    expect(compactPollingGuide).toContain(
      'Polling Drivers acquire raw records; Poll Mappers normalize those records into Engine Polling Records.',
    );
    expect(compactPollingGuide).toContain(
      'Drivers provide retry hints, but the Engine exclusively schedules durable retries and stages checkpoints.',
    );
    expect(compactArchitectureGuide).toContain(
      'A Client Project Polling Driver acquires raw Source System records; a Poll Mapper normalizes them into Engine Polling Records before the Engine publishes a complete snapshot.',
    );
    expect(compactArchitectureGuide).toContain(
      'The Driver may provide retry hints, but the Engine exclusively schedules durable retries and stages checkpoints.',
    );
  });

  it('removes client-owned contract shims after migration', () => {
    const legacyShims = [
      'systems/contracts/types.ts',
      'systems/contracts/registry.ts',
      'systems/contracts/schemas.ts',
    ];

    expect(legacyShims.filter((shim) => moduleByPath.has(shim)))
      .toEqual([]);
  });

  it('moves client production modules out of the root source tree', () => {
    const movedRoots = [
      'env.ts',
      'systems/',
      'drivers/cornerstone/',
      'drivers/sqlite/hr-employee-snapshot-source.ts',
      'drivers/sqlite/learning-employee-snapshot-source.ts',
    ];
    const rootClientModules = modules
      .filter(({ relativePath }) =>
        movedRoots.some((root) =>
          relativePath === root || relativePath.startsWith(root)))
      .map(({ relativePath }) => relativePath);

    expect(rootClientModules.filter((module) =>
      module !== 'env.ts')).toEqual([]);
    expect(clientPackageModules.length).toBeGreaterThan(20);
  });

  it('resolves every local production import in the graph', () => {
    const missing = [...graph.entries()]
      .flatMap(([importer, dependencies]) => dependencies
        .filter((dependency) => !moduleByPath.has(dependency))
        .map((dependency) => `${importer} -> ${dependency}`));

    expect(missing).toEqual([]);
  });

  it('resolves every local Client Project production import', () => {
    const modulesByPath = new Set(
      clientPackageModules.map(({ relativePath }) => relativePath),
    );
    const missing = [...clientPackageGraph.entries()]
      .flatMap(([importer, dependencies]) => dependencies
        .filter((dependency) => !modulesByPath.has(dependency))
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
