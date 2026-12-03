// SPDX-License-Identifier: Apache-2.0

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const scriptPath = fileURLToPath(
  new URL('./package-genericity-check.mjs', import.meta.url),
);
const { findForbiddenTerms } = await import(
  new URL('./package-genericity-check.mjs', import.meta.url).href
);
const fixtureDirectories: string[] = [];

function createFixture(files: Record<string, string>): string {
  const directory = mkdtempSync(join(tmpdir(), 'bridgekit-genericity-'));
  fixtureDirectories.push(directory);

  for (const [relativePath, contents] of Object.entries(files)) {
    const filePath = join(directory, relativePath);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, contents);
  }

  execFileSync('git', ['init', '--quiet'], { cwd: directory });
  execFileSync('git', ['add', '.'], { cwd: directory });

  return directory;
}

function runGenericityScript(
  directory: string,
): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [scriptPath], {
    cwd: directory,
    encoding: 'utf8',
  });
}

afterEach(() => {
  for (const directory of fixtureDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('package genericity matcher', () => {
  it('finds forbidden whole words case-insensitively with locations', () => {
    expect(
      findForbiddenTerms(
        'allowed\nPerson used by ZELLIS\nCLASSIFY_LEARNING_ONLY employee_id\n',
      ),
    ).toEqual([
      { column: 1, line: 2, term: 'person' },
      { column: 16, line: 2, term: 'zellis' },
      { column: 10, line: 3, term: 'learning' },
      { column: 24, line: 3, term: 'employee' },
    ]);
  });

  it.each(['throws', 'thread', 'personalization'])(
    'allows incidental substring %s',
    value => {
      expect(findForbiddenTerms(value)).toEqual([]);
    },
  );
});

describe('package genericity CLI', () => {
  it('reports tracked package terms with file and line locations', () => {
    const directory = createFixture({
      'packages/engine/README.md': '# Example\nEmployee adapter\n',
      'packages/baseline/package.json':
        '{"name":"generic-package","description":"throws and thread"}\n',
      'apps/example/src/example.ts': "export const vendor = 'zellis';\n",
    });

    const result = runGenericityScript(directory);
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).toBe(1);
    expect(output).toContain('packages/engine/README.md:2:1: forbidden term "employee"');
    expect(output).not.toContain('packages/baseline/package.json');
    expect(output).not.toContain('apps/example/src/example.ts');
  });

  it('passes when package content contains only allowed substrings', () => {
    const directory = createFixture({
      'packages/engine/src/example.ts':
        "export const messages = ['throws', 'thread'];\n",
      'packages/baseline/docs/example.md': 'Personalization is supported.\n',
    });

    const result = runGenericityScript(directory);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });
});
