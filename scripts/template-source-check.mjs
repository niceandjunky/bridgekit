// SPDX-License-Identifier: Apache-2.0

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const EXAMPLE_SOURCE_ROOT = 'apps/example/src';
const TEMPLATE_ROOT =
  'packages/create-bridgekit-project/templates/example';
const TEMPLATE_SOURCE_ROOT = `${TEMPLATE_ROOT}/src`;
const PRIVATE_SOURCE_DIGEST_PATH =
  'scripts/template-private-source-digests.json';
const REVIEWED_TEMPLATE_PATHS =
  'scripts/reviewed-initializer-template-paths.json';
const REQUIRED_TEMPLATE_FILES = [
  '.env.example',
  'gitignore',
  'LICENSE',
  'NOTICE',
  'package.json',
  'tsconfig.json',
  'vitest.config.ts',
];
const MONOREPO_IMPORT_PATTERN =
  /(?:^|['"])(?:\.\.\/)+(?:packages|apps)\/|@niceandjunky\/bridgekit-(?:engine|baseline)\/|@niceandjunky\/bridgekit-example(?:\/|['"])/;
const GENERATED_ARTIFACT_PATTERN =
  /(^|\/)(?:dist|coverage|node_modules|\.cache|\.turbo)(?:\/|$)|(?:\.db(?:-[a-z]+)?|\.log)$/u;
const ANCHORED_VITEST_ROOT_PATTERN =
  /root\s*:\s*fileURLToPath\(\s*new URL\(\s*['"]\.['"]\s*,\s*import\.meta\.url\s*\)\s*\)/u;

function relative(root, filePath) {
  return path.relative(root, filePath).split(path.sep).join('/');
}

function walkFiles(directory) {
  if (!existsSync(directory)) {
    return [];
  }

  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkFiles(entryPath));
    } else if (entry.isFile()) {
      files.push(entryPath);
    }
  }
  return files;
}

function normalizeStandaloneServer(contents) {
  return contents.replaceAll(
    "from '@niceandjunky/bridgekit-example'",
    "from './index.js'",
  );
}

function sourceMappings(repositoryRoot) {
  const mappings = [];
  const exampleRoot = path.join(repositoryRoot, EXAMPLE_SOURCE_ROOT);

  for (const sourcePath of walkFiles(exampleRoot)) {
    if (!sourcePath.endsWith('.ts')) {
      continue;
    }
    const contents = readFileSync(sourcePath, 'utf8');
    const sourceRelativePath = relative(exampleRoot, sourcePath);
    if (
      sourcePath.endsWith('.test.ts')
      && MONOREPO_IMPORT_PATTERN.test(contents)
    ) {
      continue;
    }
    mappings.push({
      expected: contents,
      relativePath: sourceRelativePath,
    });
  }

  const serverSourcePath = path.join(repositoryRoot, 'src/server.ts');
  if (!existsSync(serverSourcePath)) {
    return mappings;
  }
  mappings.push({
    expected: normalizeStandaloneServer(
      readFileSync(serverSourcePath, 'utf8'),
    ),
    relativePath: 'server.ts',
  });
  return mappings;
}

function privateVerificationSourcePaths(repositoryRoot) {
  const paths = [];
  const exampleRoot = path.join(repositoryRoot, EXAMPLE_SOURCE_ROOT);
  for (const sourcePath of walkFiles(exampleRoot)) {
    if (
      sourcePath.endsWith('.test.ts')
      && MONOREPO_IMPORT_PATTERN.test(readFileSync(sourcePath, 'utf8'))
    ) {
      paths.push(relative(repositoryRoot, sourcePath));
    }
  }

  for (const sourcePath of walkFiles(
    path.join(repositoryRoot, 'apps/example/test'),
  )) {
    if (sourcePath.endsWith('.ts')) {
      paths.push(relative(repositoryRoot, sourcePath));
    }
  }
  return paths.sort();
}

function auditPrivateVerificationSources(repositoryRoot) {
  const manifestPath = path.join(
    repositoryRoot,
    PRIVATE_SOURCE_DIGEST_PATH,
  );
  if (!existsSync(manifestPath)) {
    return [`missing private verification manifest: ${PRIVATE_SOURCE_DIGEST_PATH}`];
  }

  let digests;
  try {
    digests = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) {
      return [
        `invalid private verification manifest: ${PRIVATE_SOURCE_DIGEST_PATH}`,
      ];
    }
    throw error;
  }

  const failures = [];
  const actualPaths = privateVerificationSourcePaths(repositoryRoot);
  const actualPathSet = new Set(actualPaths);
  for (const sourcePath of Object.keys(digests)) {
    if (!actualPathSet.has(sourcePath)) {
      failures.push(`private Example verification source missing: ${sourcePath}`);
    }
  }
  for (const sourcePath of actualPaths) {
    const expectedDigest = digests[sourcePath];
    if (expectedDigest === undefined) {
      failures.push(
        `unreviewed private Example verification source: ${sourcePath}`,
      );
      continue;
    }
    const actualDigest = createHash('sha256')
      .update(readFileSync(path.join(repositoryRoot, sourcePath)))
      .digest('hex');
    if (actualDigest !== expectedDigest) {
      failures.push(
        `private Example verification source differs: ${sourcePath}`,
      );
    }
  }
  return failures;
}

function auditMirrors(repositoryRoot) {
  const failures = [];
  const templateSourceRoot = path.join(repositoryRoot, TEMPLATE_SOURCE_ROOT);
  const mappings = sourceMappings(repositoryRoot);
  const mappedPaths = new Set(mappings.map(({ relativePath }) => relativePath));

  for (const { expected, relativePath } of mappings) {
    const templatePath = path.join(templateSourceRoot, ...relativePath.split('/'));
    const displayedPath = `src/${relativePath}`;
    if (!existsSync(templatePath)) {
      failures.push(`missing template source: ${displayedPath}`);
      continue;
    }
    if (readFileSync(templatePath, 'utf8') !== expected) {
      failures.push(`template source differs: ${displayedPath}`);
    }
  }

  for (const templatePath of walkFiles(templateSourceRoot)) {
    const relativePath = relative(templateSourceRoot, templatePath);
    if (!mappedPaths.has(relativePath)) {
      failures.push(`unexpected template source: src/${relativePath}`);
    }
  }

  return failures;
}

function auditRequiredFiles(repositoryRoot) {
  const failures = [];
  for (const relativePath of REQUIRED_TEMPLATE_FILES) {
    if (!existsSync(path.join(repositoryRoot, TEMPLATE_ROOT, relativePath))) {
      failures.push(`missing required template file: ${relativePath}`);
    }
  }
  return failures;
}

function auditReviewedTemplatePaths(repositoryRoot) {
  const manifestPath = path.join(repositoryRoot, REVIEWED_TEMPLATE_PATHS);
  if (!existsSync(manifestPath)) {
    return [`missing reviewed template manifest: ${REVIEWED_TEMPLATE_PATHS}`];
  }

  let reviewedPaths;
  try {
    reviewedPaths = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) {
      return [`invalid reviewed template manifest: ${REVIEWED_TEMPLATE_PATHS}`];
    }
    throw error;
  }

  if (
    !Array.isArray(reviewedPaths)
    || reviewedPaths.some((filePath) =>
      typeof filePath !== 'string'
      || !filePath.startsWith('templates/')
    )
    || new Set(reviewedPaths).size !== reviewedPaths.length
  ) {
    return [`invalid reviewed template manifest: ${REVIEWED_TEMPLATE_PATHS}`];
  }

  const reviewedPathSet = new Set(reviewedPaths);
  const actualPaths = [
    ...walkFiles(path.join(
      repositoryRoot,
      'packages/create-bridgekit-project/templates',
    )),
  ]
    .map((filePath) => relative(
      path.join(repositoryRoot, 'packages/create-bridgekit-project'),
      filePath,
    ))
    .sort();
  const actualPathSet = new Set(actualPaths);

  return [
    ...reviewedPaths
      .filter((filePath) => !actualPathSet.has(filePath))
      .map((filePath) => `reviewed template file missing: ${filePath}`),
    ...actualPaths
      .filter((filePath) => !reviewedPathSet.has(filePath))
      .map((filePath) => `unreviewed template file: ${filePath}`),
  ];
}

function auditPackageManifest(repositoryRoot) {
  const relativePath = 'package.json';
  const manifestPath = path.join(repositoryRoot, TEMPLATE_ROOT, relativePath);
  if (!existsSync(manifestPath)) {
    return [];
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) {
      return [`invalid template package manifest: ${error.message}`];
    }
    throw error;
  }

  const scriptNames = Object.keys(manifest.scripts ?? {});
  const dependencies = Object.values({
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.peerDependencies,
    ...manifest.optionalDependencies,
  });
  const hasReleaseTooling = scriptNames.some((name) =>
    /(?:^|:)(?:release|publish|pack|package)(?:$|:)/u.test(name));
  const hasMonorepoDependency = dependencies.some((value) =>
    typeof value === 'string'
    && /^(?:file:|link:|workspace:)/u.test(value));
  if (
    manifest.workspaces !== undefined
    || hasReleaseTooling
    || hasMonorepoDependency
  ) {
    return [`monorepo-only package configuration: ${relativePath}`];
  }
  return [];
}

function auditVitestRoot(repositoryRoot) {
  const relativePath = 'vitest.config.ts';
  const configPath = path.join(repositoryRoot, TEMPLATE_ROOT, relativePath);
  if (!existsSync(configPath)) {
    return [];
  }
  return ANCHORED_VITEST_ROOT_PATTERN.test(readFileSync(configPath, 'utf8'))
    ? []
    : ['Example Vitest config must anchor root to the template directory'];
}

function auditSanitation(repositoryRoot) {
  const failures = [];
  const templateRoot = path.join(repositoryRoot, TEMPLATE_ROOT);
  for (const filePath of walkFiles(templateRoot)) {
    const relativePath = relative(templateRoot, filePath);
    if (GENERATED_ARTIFACT_PATTERN.test(relativePath)) {
      failures.push(`generated or local artifact: ${relativePath}`);
    }
    const contents = readFileSync(filePath, 'utf8');
    if (
      /\.(?:[cm]?js|ts)$/u.test(relativePath)
      && MONOREPO_IMPORT_PATTERN.test(contents)
    ) {
      failures.push(`monorepo or private Engine import: ${relativePath}`);
    }
  }

  const environmentPath = path.join(templateRoot, '.env.example');
  if (existsSync(environmentPath)) {
    const environment = readFileSync(environmentPath, 'utf8');
    if (!/^MOCK_OUTBOUND=true$/mu.test(environment)) {
      failures.push(
        'template Mock Outbound Mode default must be true: .env.example',
      );
    }
    for (const line of environment.split(/\r?\n/u)) {
      const match =
        /^(?:[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|CREDENTIAL|API_KEY))=(.+)$/u
          .exec(line);
      if (match?.[1]?.trim()) {
        failures.push(
          `credential value in template environment: ${line.split('=')[0]}`,
        );
      }
    }
  }

  return failures;
}

function auditTemplate() {
  const repositoryRoot = process.cwd();
  return [
    ...auditMirrors(repositoryRoot),
    ...auditPrivateVerificationSources(repositoryRoot),
    ...auditRequiredFiles(repositoryRoot),
    ...auditReviewedTemplatePaths(repositoryRoot),
    ...auditPackageManifest(repositoryRoot),
    ...auditVitestRoot(repositoryRoot),
    ...auditSanitation(repositoryRoot),
  ];
}

function main() {
  const failures = auditTemplate();
  if (failures.length === 0) {
    return;
  }

  process.stderr.write(`${failures.join('\n')}\n`);
  process.exitCode = 1;
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main();
}
