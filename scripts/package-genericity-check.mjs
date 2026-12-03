// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const PACKAGE_PATHS = ['packages/engine', 'packages/baseline'];
const FORBIDDEN_TERM_PATTERN =
  /(?<![A-Za-z0-9])(person|employee|hr|learning|zellis|cornerstone)(?![A-Za-z0-9])/giu;

export function findForbiddenTerms(contents) {
  return [...contents.matchAll(FORBIDDEN_TERM_PATTERN)].map(match => {
    const offset = match.index;
    const lineStart = contents.lastIndexOf('\n', offset - 1) + 1;

    return {
      column: offset - lineStart + 1,
      line: contents.slice(0, offset).split('\n').length,
      term: match[0].toLowerCase(),
    };
  });
}

function trackedPackageFiles() {
  return execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--', ...PACKAGE_PATHS],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
    },
  )
    .split('\0')
    .filter(Boolean)
    .filter(path => existsSync(resolve(process.cwd(), path)));
}

function auditPackages() {
  const failures = [];

  for (const path of trackedPackageFiles()) {
    const contents = readFileSync(resolve(process.cwd(), path), 'utf8');
    for (const match of findForbiddenTerms(contents)) {
      failures.push(
        `${path}:${match.line}:${match.column}: forbidden term "${match.term}" in reusable package`,
      );
    }
  }

  return failures;
}

function main() {
  const failures = auditPackages();
  if (failures.length === 0) {
    return;
  }

  process.stderr.write(`${failures.join('\n')}\n`);
  process.exitCode = 1;
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main();
}
