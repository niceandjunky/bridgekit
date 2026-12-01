// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import process from 'node:process';

const IDENTIFIER = 'Apache-2.0';
const SUPPORTED_EXTENSIONS = new Set(['.cjs', '.js', '.mjs', '.sh', '.ts']);
const FILE_DISPOSITION = {
  excluded: 'excluded',
  included: 'included',
  unsupported: 'unsupported',
};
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

function classifyFile(path) {
  if (isExcluded(path)) {
    return FILE_DISPOSITION.excluded;
  }

  if (path.startsWith('src/')) {
    return extname(path) === '.ts'
      ? FILE_DISPOSITION.included
      : FILE_DISPOSITION.unsupported;
  }

  if (path.startsWith('scripts/')) {
    return SUPPORTED_EXTENSIONS.has(extname(path))
      ? FILE_DISPOSITION.included
      : FILE_DISPOSITION.unsupported;
  }

  if (!path.includes('/') && /\.config\.(?:cjs|js|mjs|ts)$/.test(path)) {
    return FILE_DISPOSITION.included;
  }

  return FILE_DISPOSITION.excluded;
}

function trackedFiles() {
  return execFileSync('git', ['ls-files', '-z', '--cached'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean)
    .filter(path => existsSync(join(process.cwd(), path)));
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

function expectedHeader(path) {
  return `${commentPrefix(path)} SPDX-License-Identifier: ${IDENTIFIER}`;
}

function isSpdxHeaderLine(line) {
  return /^\s*(?:\/\/+|#|\*|\/\*)\s*SPDX-License-Identifier:/.test(line);
}

function hasExpectedHeader(contents, path) {
  const lines = contents.split(/\r?\n/);
  const headerIndexes = lines.flatMap((line, index) =>
    isSpdxHeaderLine(line) ? [index] : [],
  );

  return (
    headerIndexes.length === 1 &&
    lines[headerIndexes[0]] === expectedHeader(path) &&
    headerIndexes[0] <= insertionIndex(lines)
  );
}

function writeExpectedHeader(contents, path) {
  const newline = contents.includes('\r\n') ? '\r\n' : '\n';
  const lines = contents.split(/\r?\n/);
  const withoutHeaders = lines.filter(line => !isSpdxHeaderLine(line));
  const index = insertionIndex(withoutHeaders);
  const header = expectedHeader(path);

  withoutHeaders.splice(index, 0, header);
  return withoutHeaders.join(newline);
}

const mode = process.argv[2];
if (mode !== '--check' && mode !== '--write') {
  process.stderr.write('Usage: node scripts/license-headers.mjs --check|--write\n');
  process.exitCode = 2;
} else {
  const failures = [];

  for (const path of trackedFiles()) {
    const disposition = classifyFile(path);
    if (disposition === FILE_DISPOSITION.excluded) {
      continue;
    }

    if (disposition === FILE_DISPOSITION.unsupported) {
      failures.push(`${path}: unsupported source extension in included scope`);
      continue;
    }

    const absolutePath = join(process.cwd(), path);
    const contents = readFileSync(absolutePath, 'utf8');
    if (mode === '--write') {
      const corrected = writeExpectedHeader(contents, path);
      if (corrected !== contents) {
        writeFileSync(absolutePath, corrected);
      }
    } else if (!hasExpectedHeader(contents, path)) {
      failures.push(`${path}: missing or incorrect SPDX header`);
    }
  }

  if (failures.length > 0) {
    process.stderr.write(`${failures.join('\n')}\n`);
    process.exitCode = 1;
  }
}
