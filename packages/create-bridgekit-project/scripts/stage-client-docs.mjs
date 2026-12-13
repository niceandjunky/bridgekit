// SPDX-License-Identifier: Apache-2.0
import {
  cp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
} from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const repositoryRoot = path.resolve(packageRoot, '../..');
const sourceRoot = path.join(repositoryRoot, 'docs/client-project');
const destinationRoot = path.join(packageRoot, 'dist/client-docs');
const manifest = JSON.parse(
  await readFile(path.join(sourceRoot, 'manifest.json'), 'utf8'),
);

if (
  manifest === null
  || typeof manifest !== 'object'
  || !Array.isArray(manifest.common)
  || typeof manifest.templates !== 'object'
  || manifest.templates === null
) {
  throw new Error('Invalid docs/client-project/manifest.json');
}

const templateNames = ['blank', 'example'];
const configuredSources = [
  ...manifest.common,
  ...templateNames.flatMap((template) => manifest.templates[template] ?? []),
];
if (
  configuredSources.length === 0
  || configuredSources.some((entry) =>
    typeof entry !== 'string' || entry.trim().length === 0)
) {
  throw new Error('Client documentation manifest must name non-empty folders');
}

for (const template of templateNames) {
  if (
    !Array.isArray(manifest.templates[template])
    || manifest.templates[template].length === 0
  ) {
    throw new Error(`Client documentation manifest is missing ${template}`);
  }
}

for (const relativeDirectory of configuredSources) {
  const sourceDirectory = path.resolve(sourceRoot, relativeDirectory);
  const relative = path.relative(sourceRoot, sourceDirectory);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Documentation source escapes canonical root: ${relativeDirectory}`);
  }
  const metadata = await stat(sourceDirectory).catch((error) => {
    throw new Error(`Missing client documentation source: ${relativeDirectory}`, {
      cause: error,
    });
  });
  if (!metadata.isDirectory()) {
    throw new Error(`Client documentation source is not a directory: ${relativeDirectory}`);
  }
  if ((await readdir(sourceDirectory, { recursive: true })).length === 0) {
    throw new Error(`Client documentation source is empty: ${relativeDirectory}`);
  }
}

await rm(destinationRoot, { force: true, recursive: true });
await mkdir(path.dirname(destinationRoot), { recursive: true });
await cp(sourceRoot, destinationRoot, {
  errorOnExist: true,
  force: false,
  recursive: true,
});
