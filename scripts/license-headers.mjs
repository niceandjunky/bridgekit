// SPDX-License-Identifier: Apache-2.0

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

const IDENTIFIER = 'Apache-2.0';
const SUPPORTED_EXTENSIONS = new Set(['.cjs', '.js', '.mjs', '.sh', '.ts']);
const EXCLUDED_DIRECTORY_PREFIXES = [
  '.data',
  '.agents',
  '.git',
  '.github',
  '.test-data',
  'coverage',
  'dist',
  'node_modules',
  'third_party',
  'vendor',
];
const EXCLUDED_FILE_PATTERNS = [
  path => path === 'LICENSE',
  path => path === 'package-lock.json',
  path => path === 'package.json',
  path => path.endsWith('.db'),
  path => path.endsWith('.db-shm'),
  path => path.endsWith('.db-wal'),
  path => path.endsWith('.md'),
  path => path.endsWith('.json'),
  path => path === '.gitignore',
  path => path.startsWith('.env'),
  path => path.endsWith('.yaml'),
  path => path.endsWith('.yml'),
];

function toRelativePath(path) {
  return relative(process.cwd(), path).split('\\').join('/');
}

function isExcluded(path) {
  if (
    EXCLUDED_DIRECTORY_PREFIXES.some(
      prefix => path === prefix || path.startsWith(`${prefix}/`) || path.includes(`/${prefix}/`),
    )
  ) {
    return true;
  }

  return EXCLUDED_FILE_PATTERNS.some(predicate => predicate(path));
}

function includedFile(path) {
  if (path.startsWith('src/')) {
    return extname(path) === '.ts' || 'unsupported';
  }

  if (path.startsWith('scripts/')) {
    return SUPPORTED_EXTENSIONS.has(extname(path)) || 'unsupported';
  }

  if (!path.includes('/') && /\.config\.(?:cjs|js|mjs|ts)$/.test(path)) {
    return true;
  }

  return false;
}

function walk(directory) {
  const files = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolutePath = join(directory, entry.name);
    const path = toRelativePath(absolutePath);

    if (isExcluded(path)) {
      continue;
    }

    if (entry.isDirectory()) {
      files.push(...walk(absolutePath));
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    const included = includedFile(path);
    if (included) {
      files.push({ path, absolutePath, supported: included === true });
    }
  }

  return files;
}

function commentPrefix(path) {
  return extname(path) === '.sh' ? '#' : '//';
}

function insertionIndex(lines) {
  let index = lines[0]?.startsWith('#!') ? 1 : 0;

  while (
    lines[index]?.startsWith('///') ||
    /^\s*(['"])use [^'"]+\1;\s*$/.test(lines[index] ?? '')
  ) {
    index += 1;
  }

  return index;
}

function hasExpectedHeader(contents, path) {
  const lines = contents.split(/\r?\n/);
  const header = `${commentPrefix(path)} SPDX-License-Identifier: ${IDENTIFIER}`;
  const headerIndex = lines.indexOf(header);

  return headerIndex >= 0 && headerIndex <= insertionIndex(lines);
}

function writeExpectedHeader(contents, path) {
  const newline = contents.includes('\r\n') ? '\r\n' : '\n';
  const lines = contents.split(/\r?\n/);
  const withoutHeaders = lines.filter(
    line => !/^(?:\/\/|#)\s*SPDX-License-Identifier:/.test(line),
  );
  const index = insertionIndex(withoutHeaders);
  const header = `${commentPrefix(path)} SPDX-License-Identifier: ${IDENTIFIER}`;

  withoutHeaders.splice(index, 0, header);
  return withoutHeaders.join(newline);
}

const mode = process.argv[2];
if (mode !== '--check' && mode !== '--write') {
  console.error('Usage: node scripts/license-headers.mjs --check|--write');
  process.exitCode = 2;
} else {
  const failures = [];

  for (const file of walk(process.cwd())) {
    if (!file.supported) {
      failures.push(`${file.path}: unsupported source extension in included scope`);
      continue;
    }

    const contents = readFileSync(file.absolutePath, 'utf8');
    if (mode === '--write') {
      const corrected = writeExpectedHeader(contents, file.path);
      if (corrected !== contents) {
        writeFileSync(file.absolutePath, corrected);
      }
    } else if (!hasExpectedHeader(contents, file.path)) {
      failures.push(`${file.path}: missing or incorrect SPDX header`);
    }
  }

  if (failures.length > 0) {
    console.error(failures.join('\n'));
    process.exitCode = 1;
  }
}
