// SPDX-License-Identifier: Apache-2.0

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const scriptPath = fileURLToPath(
  new URL('./template-source-check.mjs', import.meta.url),
);
const fixtureDirectories: string[] = [];

function writeFixtureFile(
  repositoryRoot: string,
  relativePath: string,
  contents: string,
): void {
  const filePath = join(repositoryRoot, relativePath);
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, contents);
}

function createFixture(): string {
  const repositoryRoot = mkdtempSync(
    join(tmpdir(), 'bridgekit-template-source-'),
  );
  fixtureDirectories.push(repositoryRoot);

  writeFixtureFile(
    repositoryRoot,
    'apps/example/src/example.ts',
    "export const mode = 'example';\n",
  );
  writeFixtureFile(
    repositoryRoot,
    'apps/example/src/example.test.ts',
    "import { mode } from './example.js';\n\nexport { mode };\n",
  );
  const privateTestContents =
    "import { value } from '../../../../packages/engine/src/private.js';\n";
  writeFixtureFile(
    repositoryRoot,
    'apps/example/src/private.test.ts',
    privateTestContents,
  );
  writeFixtureFile(
    repositoryRoot,
    'scripts/template-private-source-digests.json',
    JSON.stringify({
      'apps/example/src/private.test.ts': createHash('sha256')
        .update(privateTestContents)
        .digest('hex'),
    }),
  );
  writeFixtureFile(
    repositoryRoot,
    'src/server.ts',
    "import { main } from '@niceandjunky/bridgekit-example';\n\nmain();\n",
  );
  writeFixtureFile(
    repositoryRoot,
    'packages/create-bridgekit-project/templates/example/src/example.ts',
    "export const mode = 'example';\n",
  );
  writeFixtureFile(
    repositoryRoot,
    'packages/create-bridgekit-project/templates/example/src/example.test.ts',
    "import { mode } from './example.js';\n\nexport { mode };\n",
  );
  writeFixtureFile(
    repositoryRoot,
    'packages/create-bridgekit-project/templates/example/src/server.ts',
    "import { main } from './index.js';\n\nmain();\n",
  );
  writeFixtureFile(
    repositoryRoot,
    'packages/create-bridgekit-project/templates/example/.env.example',
    'MOCK_OUTBOUND=true\nHR_WEBHOOK_SECRET=\n',
  );
  writeFixtureFile(
    repositoryRoot,
    'packages/create-bridgekit-project/templates/example/gitignore',
    'node_modules/\n',
  );
  writeFixtureFile(
    repositoryRoot,
    'packages/create-bridgekit-project/templates/example/README.md',
    '# Example\n',
  );
  writeFixtureFile(
    repositoryRoot,
    'packages/create-bridgekit-project/templates/example/package.json',
    '{"name":"example","private":true}\n',
  );
  writeFixtureFile(
    repositoryRoot,
    'packages/create-bridgekit-project/templates/example/tsconfig.json',
    '{}\n',
  );
  writeFixtureFile(
    repositoryRoot,
    'packages/create-bridgekit-project/templates/example/vitest.config.ts',
    `import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
});
`,
  );
  writeFixtureFile(
    repositoryRoot,
    'packages/create-bridgekit-project/templates/example/LICENSE',
    'Apache License\n',
  );
  writeFixtureFile(
    repositoryRoot,
    'packages/create-bridgekit-project/templates/example/NOTICE',
    'Bridgekit\n',
  );
  writeFixtureFile(
    repositoryRoot,
    'scripts/reviewed-initializer-template-paths.json',
    JSON.stringify([
      'templates/example/.env.example',
      'templates/example/LICENSE',
      'templates/example/NOTICE',
      'templates/example/README.md',
      'templates/example/gitignore',
      'templates/example/package.json',
      'templates/example/src/example.test.ts',
      'templates/example/src/example.ts',
      'templates/example/src/server.ts',
      'templates/example/tsconfig.json',
      'templates/example/vitest.config.ts',
    ]),
  );

  execFileSync('git', ['init', '--quiet'], { cwd: repositoryRoot });
  execFileSync('git', ['add', '.'], { cwd: repositoryRoot });
  return repositoryRoot;
}

function runTemplateSourceCheck(repositoryRoot: string) {
  return spawnSync(process.execPath, [scriptPath], {
    cwd: repositoryRoot,
    encoding: 'utf8',
  });
}

afterEach(() => {
  for (const directory of fixtureDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('template source CLI', () => {
  it('accepts a canonical template that mirrors reviewed Example sources', () => {
    const repositoryRoot = createFixture();

    const result = runTemplateSourceCheck(repositoryRoot);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });

  it('reports changed and missing canonical source files', () => {
    const repositoryRoot = createFixture();
    writeFixtureFile(
      repositoryRoot,
      'packages/create-bridgekit-project/templates/example/src/example.ts',
      "export const mode = 'changed';\n",
    );
    rmSync(join(
      repositoryRoot,
      'packages/create-bridgekit-project/templates/example/src/example.test.ts',
    ));

    const result = runTemplateSourceCheck(repositoryRoot);
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).toBe(1);
    expect(output).toContain('template source differs: src/example.ts');
    expect(output).toContain('missing template source: src/example.test.ts');
  });

  it('rejects generated content, credentials, and monorepo imports', () => {
    const repositoryRoot = createFixture();
    writeFixtureFile(
      repositoryRoot,
      'packages/create-bridgekit-project/templates/example/dist/index.js',
      'export {};\n',
    );
    writeFixtureFile(
      repositoryRoot,
      'packages/create-bridgekit-project/templates/example/.env.example',
      'MOCK_OUTBOUND=true\nHR_WEBHOOK_SECRET=personal-secret\n',
    );
    writeFixtureFile(
      repositoryRoot,
      'packages/create-bridgekit-project/templates/example/src/private.ts',
      "export { value } from '@niceandjunky/bridgekit-engine/private.js';\n",
    );
    writeFixtureFile(
      repositoryRoot,
      'packages/create-bridgekit-project/templates/example/package.json',
      JSON.stringify({
        name: 'example',
        private: true,
        scripts: { release: 'npm publish' },
        dependencies: {
          '@niceandjunky/bridgekit-engine': 'file:../../../../../packages/engine',
        },
      }),
    );

    const result = runTemplateSourceCheck(repositoryRoot);
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).toBe(1);
    expect(output).toContain('generated or local artifact: dist/index.js');
    expect(output).toContain(
      'credential value in template environment: HR_WEBHOOK_SECRET',
    );
    expect(output).toContain('monorepo or private Engine import: src/private.ts');
    expect(output).toContain(
      'monorepo-only package configuration: package.json',
    );
  });

  it('rejects template files absent from the reviewed package inventory', () => {
    const repositoryRoot = createFixture();
    writeFixtureFile(
      repositoryRoot,
      'packages/create-bridgekit-project/templates/example/src/new.ts',
      'export const value = 1;\n',
    );

    const result = runTemplateSourceCheck(repositoryRoot);

    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain(
      'unreviewed template file: templates/example/src/new.ts',
    );
  });

  it('rejects an Example Vitest config without an anchored template root', () => {
    const repositoryRoot = createFixture();
    writeFixtureFile(
      repositoryRoot,
      'packages/create-bridgekit-project/templates/example/vitest.config.ts',
      `import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
});
`,
    );

    const result = runTemplateSourceCheck(repositoryRoot);
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).toBe(1);
    expect(output).toContain(
      'Example Vitest config must anchor root to the template directory',
    );
  });

  it('reports drift in private Example verification sources', () => {
    const repositoryRoot = createFixture();
    writeFixtureFile(
      repositoryRoot,
      'apps/example/src/private.test.ts',
      "import { changed } from '../../../../packages/engine/src/private.js';\n",
    );

    const result = runTemplateSourceCheck(repositoryRoot);

    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain(
      'private Example verification source differs: ' +
        'apps/example/src/private.test.ts',
    );
  });
});
