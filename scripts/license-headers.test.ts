// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const scriptPath = fileURLToPath(
  new URL('./license-headers.mjs', import.meta.url),
);
const fixtureDirectories: string[] = [];

function createFixture(
  files: Record<string, string>,
): { directory: string } {
  const directory = mkdtempSync(join(tmpdir(), 'bridgekit-license-headers-'));
  fixtureDirectories.push(directory);

  for (const [relativePath, contents] of Object.entries(files)) {
    const filePath = join(directory, relativePath);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, contents);
  }

  execFileSync('git', ['init', '--quiet'], { cwd: directory });
  execFileSync('git', ['add', '.'], { cwd: directory });

  return { directory };
}

function runLicenseScript(
  directory: string,
  mode: '--check' | '--write',
): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [scriptPath, mode], {
    cwd: directory,
    encoding: 'utf8',
  });
}

afterEach(() => {
  for (const directory of fixtureDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('license header CLI', () => {
  it('reports an in-scope file with a missing header', () => {
    const { directory } = createFixture({
      'src/example.ts': 'export const example = true;\n',
    });

    const result = runLicenseScript(directory, '--check');
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).not.toBe(0);
    expect(output).toContain('src/example.ts');
  });

  it('corrects an incorrect header in write mode', () => {
    const { directory } = createFixture({
      'src/example.ts':
        '// SPDX-License-Identifier: MIT\nexport const example = true;\n',
    });

    const result = runLicenseScript(directory, '--write');

    expect(result.status).toBe(0);
    expect(readFileSync(join(directory, 'src/example.ts'), 'utf8')).toBe(
      '// SPDX-License-Identifier: Apache-2.0\nexport const example = true;\n',
    );
  });

  it('reports an in-scope file with an incorrect header', () => {
    const { directory } = createFixture({
      'src/example.ts':
        '// SPDX-License-Identifier: MIT\nexport const example = true;\n',
    });

    const result = runLicenseScript(directory, '--check');
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).not.toBe(0);
    expect(output).toContain('src/example.ts');
  });

  it('reports an extra incorrect header', () => {
    const { directory } = createFixture({
      'src/example.ts':
        '// SPDX-License-Identifier: Apache-2.0\nexport const example = true;\n// SPDX-License-Identifier: MIT\n',
    });

    const result = runLicenseScript(directory, '--check');
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).not.toBe(0);
    expect(output).toContain('src/example.ts');
  });

  it('does not change a file on repeated writes', () => {
    const { directory } = createFixture({
      'src/example.ts': 'export const example = true;\n',
    });

    expect(runLicenseScript(directory, '--write').status).toBe(0);
    const firstWrite = readFileSync(join(directory, 'src/example.ts'), 'utf8');
    expect(runLicenseScript(directory, '--write').status).toBe(0);

    expect(readFileSync(join(directory, 'src/example.ts'), 'utf8')).toBe(
      firstWrite,
    );
  });

  it('preserves a shebang while adding a header', () => {
    const { directory } = createFixture({
      'scripts/run.sh': '#!/usr/bin/env bash\nset -euo pipefail\n',
    });

    const result = runLicenseScript(directory, '--write');

    expect(result.status).toBe(0);
    expect(readFileSync(join(directory, 'scripts/run.sh'), 'utf8')).toBe(
      '#!/usr/bin/env bash\n# SPDX-License-Identifier: Apache-2.0\nset -euo pipefail\n',
    );
  });

  it.each([
    ['src/example.ts', 'export const example = true;\n'],
    ['scripts/example.js', 'export const example = true;\n'],
    ['scripts/example.mjs', 'export const example = true;\n'],
    ['scripts/example.cjs', 'module.exports = {};\n'],
    ['scripts/example.ts', 'export const example = true;\n'],
    ['scripts/example.sh', 'echo example\n'],
    ['example.config.js', 'export default {};\n'],
    ['example.config.mjs', 'export default {};\n'],
    ['example.config.cjs', 'module.exports = {};\n'],
    ['example.config.ts', 'export default {};\n'],
  ])('writes a header for %s', (relativePath, contents) => {
    const { directory } = createFixture({ [relativePath]: contents });

    const result = runLicenseScript(directory, '--write');

    expect(result.status).toBe(0);
    const written = readFileSync(join(directory, relativePath), 'utf8');
    expect(written).toMatch(/^(?:\/\/|#) SPDX-License-Identifier: Apache-2\.0\n/);
  });

  it('preserves a required parser directive before the header', () => {
    const { directory } = createFixture({
      'scripts/example.mjs': "'use client';\nexport const example = true;\n",
    });

    const result = runLicenseScript(directory, '--write');

    expect(result.status).toBe(0);
    expect(readFileSync(join(directory, 'scripts/example.mjs'), 'utf8')).toBe(
      "'use client';\n// SPDX-License-Identifier: Apache-2.0\nexport const example = true;\n",
    );
  });

  it('does not add headers to representative excluded paths', () => {
    const excludedFiles = {
      'README.md': '# Read me\n',
      'package.json': '{"license":"MIT"}\n',
      'package-lock.json': '{"lockfileVersion":3}\n',
      '.data/app.db': 'fixture\n',
      'dist/output.js': 'fixture\n',
      'coverage/result.js': 'fixture\n',
      '.github/workflows/audit.yml': 'fixture\n',
      'node_modules/package/index.js': 'fixture\n',
      'vendor/package/index.js': 'fixture\n',
      '.env.example': 'SECRET=\n',
    };
    const { directory } = createFixture(excludedFiles);

    const result = runLicenseScript(directory, '--write');

    expect(result.status).toBe(0);
    for (const [relativePath, contents] of Object.entries(excludedFiles)) {
      expect(readFileSync(join(directory, relativePath), 'utf8')).toBe(contents);
    }
  });

  it('ignores untracked files outside the policy inventory', () => {
    const { directory } = createFixture({
      'src/tracked.ts':
        '// SPDX-License-Identifier: Apache-2.0\nexport const tracked = true;\n',
    });
    writeFileSync(
      join(directory, 'src/untracked.ts'),
      'export const untracked = true;\n',
    );

    const result = runLicenseScript(directory, '--check');

    expect(result.status).toBe(0);
  });

  it('ignores tracked files removed by a pending move', () => {
    const { directory } = createFixture({
      'src/moved.ts':
        '// SPDX-License-Identifier: Apache-2.0\nexport const moved = true;\n',
      'src/remaining.ts':
        '// SPDX-License-Identifier: Apache-2.0\nexport const remaining = true;\n',
    });
    unlinkSync(join(directory, 'src/moved.ts'));

    const result = runLicenseScript(directory, '--check');

    expect(result.status).toBe(0);
  });

  it('fails instead of ignoring an unknown source extension in scope', () => {
    const { directory } = createFixture({
      'scripts/example.py': 'print("example")\n',
    });

    const result = runLicenseScript(directory, '--check');
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).not.toBe(0);
    expect(output).toContain('scripts/example.py');
    expect(output).toContain('unsupported source extension');
  });
});
