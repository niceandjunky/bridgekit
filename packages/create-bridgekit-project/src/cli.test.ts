// SPDX-License-Identifier: Apache-2.0
import {
  spawnSync,
} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from './cli.js';

const temporaryDirectories: string[] = [];
const initializerRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

afterEach(() => {
  for (const directory of temporaryDirectories) {
    rmSync(directory, { force: true, recursive: true });
  }
  temporaryDirectories.length = 0;
});

describe('create Bridgekit project CLI', () => {
  it('prompts for all project choices in an interactive session', async () => {
    const targetDirectory = path.join(
      temporaryDirectory(),
      'interactive-project',
    );
    const input = new PassThrough();
    const output = new PassThrough();
    let outputText = '';
    let promptIndex = 0;
    const answers = [
      targetDirectory,
      '2',
      '@acme/interactive-project',
      'Acme Interactive Project',
    ];
    output.on('data', (chunk: Buffer) => {
      outputText += chunk.toString();
      const prompt = chunk.toString();
      if (
        promptIndex < answers.length
        && [
          /Target directory:/u,
          /Template \[1-2\]:/u,
          /npm package name:/u,
          /Display name:/u,
        ][promptIndex]?.test(prompt)
      ) {
        input.write(`${answers[promptIndex]}\n`);
        promptIndex += 1;
      }
    });

    await runCli(['--no-install'], {
      cwd: process.cwd(),
      input,
      interactive: true,
      output,
    });
    input.end();

    const manifest = JSON.parse(
      readFileSync(path.join(targetDirectory, 'package.json'), 'utf8'),
    ) as { description: string; name: string };
    expect(manifest).toMatchObject({
      name: '@acme/interactive-project',
      description: 'Acme Interactive Project',
    });
    expect(outputText).toMatch(/Blank Starter/u);
    expect(outputText).toMatch(/HR\/Learning Example/u);
  });

  it('overwrites generated files explicitly while preserving unrelated files', async () => {
    const targetDirectory = path.join(
      temporaryDirectory(),
      'occupied-project',
    );
    mkdirSync(targetDirectory);
    writeFileSync(path.join(targetDirectory, 'README.md'), 'Old README');
    writeFileSync(path.join(targetDirectory, 'keep.txt'), 'keep me');
    const output = new PassThrough();

    await runCli([
      targetDirectory,
      '--template',
      'blank',
      '--name',
      '@acme/forced-project',
      '--display-name',
      'Acme Forced Project',
      '--no-install',
      '--force',
    ], {
      cwd: process.cwd(),
      input: new PassThrough(),
      interactive: false,
      output,
    });

    expect(readFileSync(
      path.join(targetDirectory, 'README.md'),
      'utf8',
    )).toContain('# Acme Forced Project');
    expect(readFileSync(
      path.join(targetDirectory, 'keep.txt'),
      'utf8',
    )).toBe('keep me');
  });

  it('cleans a failed generation without changing existing files', async () => {
    const rootDirectory = temporaryDirectory();
    const targetDirectory = path.join(rootDirectory, 'failed-project');
    mkdirSync(targetDirectory);
    writeFileSync(path.join(targetDirectory, 'keep.txt'), 'keep me');
    const originalPath = process.env.PATH;
    const binDirectory = path.join(rootDirectory, 'bin');
    mkdirSync(binDirectory);
    writeFileSync(
      path.join(binDirectory, 'npm'),
      '#!/bin/sh\nexit 23\n',
    );
    chmodSync(path.join(binDirectory, 'npm'), 0o755);
    process.env.PATH = `${binDirectory}:${originalPath ?? ''}`;

    try {
      await expect(runCli(automationArguments(targetDirectory, '--force'), {
        cwd: process.cwd(),
        input: new PassThrough(),
        interactive: false,
        output: new PassThrough(),
      })).rejects.toThrow(/npm install failed with exit code 23/u);
    } finally {
      process.env.PATH = originalPath;
    }

    expect(readFileSync(
      path.join(targetDirectory, 'keep.txt'),
      'utf8',
    )).toBe('keep me');
    expect(existsSync(
      path.join(targetDirectory, 'package.json'),
    )).toBe(false);
  });

  it('skips installation and lockfile generation', async () => {
    const targetDirectory = path.join(
      temporaryDirectory(),
      'no-install-project',
    );

    await runCli(
      automationArguments(targetDirectory, '--no-install'),
      testRuntime(),
    );

    expect(existsSync(
      path.join(targetDirectory, 'package-lock.json'),
    )).toBe(false);
    expect(existsSync(
      path.join(targetDirectory, 'node_modules'),
    )).toBe(false);
  });

  it('installs dependencies and requires lockfile generation by default', async () => {
    const rootDirectory = temporaryDirectory();
    const targetDirectory = path.join(rootDirectory, 'installed-project');
    const originalPath = process.env.PATH;
    const binDirectory = path.join(rootDirectory, 'bin');
    mkdirSync(binDirectory);
    writeFileSync(
      path.join(binDirectory, 'npm'),
      '#!/bin/sh\nprintf "{}" > package-lock.json\n',
    );
    chmodSync(path.join(binDirectory, 'npm'), 0o755);
    process.env.PATH = `${binDirectory}:${originalPath ?? ''}`;

    try {
      await runCli(
        automationArguments(targetDirectory),
        testRuntime(),
      );
    } finally {
      process.env.PATH = originalPath;
    }

    expect(readFileSync(
      path.join(targetDirectory, 'package-lock.json'),
      'utf8',
    )).toBe('{}');
  });

  it('initializes Git only when explicitly requested', async () => {
    const rootDirectory = temporaryDirectory();
    const plainTarget = path.join(rootDirectory, 'plain-project');
    const gitTarget = path.join(rootDirectory, 'git-project');

    await runCli(
      automationArguments(plainTarget, '--no-install'),
      testRuntime(),
    );
    await runCli(
      automationArguments(gitTarget, '--no-install', '--git'),
      testRuntime(),
    );

    expect(existsSync(path.join(plainTarget, '.git'))).toBe(false);
    expect(existsSync(path.join(gitTarget, '.git', 'HEAD'))).toBe(true);
    expect(existsSync(path.join(gitTarget, '.git', 'config'))).toBe(true);
  });

  it('rolls back a failed force publish', async () => {
    const targetDirectory = path.join(
      temporaryDirectory(),
      'unsafe-collision',
    );
    mkdirSync(path.join(targetDirectory, 'README.md'), { recursive: true });
    writeFileSync(path.join(targetDirectory, 'LICENSE'), 'old license');
    writeFileSync(path.join(targetDirectory, 'keep.txt'), 'keep me');

    await expect(runCli(
      automationArguments(targetDirectory, '--no-install', '--force'),
      testRuntime(),
    )).rejects.toThrow(/Cannot overwrite non-file/u);

    expect(existsSync(path.join(targetDirectory, 'package.json'))).toBe(false);
    expect(existsSync(path.join(targetDirectory, '.env.example'))).toBe(false);
    expect(readFileSync(
      path.join(targetDirectory, 'LICENSE'),
      'utf8',
    )).toBe('old license');
    expect(readFileSync(
      path.join(targetDirectory, 'keep.txt'),
      'utf8',
    )).toBe('keep me');
    expect(existsSync(path.join(targetDirectory, 'README.md'))).toBe(true);
  });

  it('preserves a replacement created during failed force rollback', async () => {
    const rootDirectory = temporaryDirectory();
    const targetDirectory = path.join(rootDirectory, 'replacement-collision');
    mkdirSync(path.join(targetDirectory, 'README.md'), { recursive: true });
    writeFileSync(
      path.join(targetDirectory, '.gitignore'),
      Buffer.alloc(16 * 1024 * 1024, 'x'),
    );
    writeFileSync(path.join(targetDirectory, 'LICENSE'), 'old license');
    writeFileSync(path.join(targetDirectory, 'NOTICE'), 'old notice');
    writeFileSync(path.join(targetDirectory, 'keep.txt'), 'keep me');

    const generation = runCli(
      automationArguments(targetDirectory, '--no-install', '--force'),
      testRuntime(),
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    await replacePublishedFiles(targetDirectory);
    const error = await generation;

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/recovery data/u);
    expect(readFileSync(
      path.join(targetDirectory, '.env.example'),
      'utf8',
    )).toContain('replacement-owned-by-user');
    expect(readFileSync(
      path.join(targetDirectory, 'keep.txt'),
      'utf8',
    )).toBe('keep me');
    expect(readFileSync(
      path.join(targetDirectory, '.gitignore'),
      'utf8',
    )).toContain('replacement-owned-by-user');
    expect(readFileSync(
      path.join(targetDirectory, 'LICENSE'),
      'utf8',
    )).toBe('old license');
    expect(readFileSync(
      path.join(targetDirectory, 'NOTICE'),
      'utf8',
    )).toBe('old notice');
    const recoveryDirectory = readdirSync(targetDirectory)
      .find((entry) => entry.startsWith('.bridgekit-rollback-'));
    expect(recoveryDirectory).toBeDefined();
    expect(readFileSync(
      path.join(
        targetDirectory,
        recoveryDirectory as string,
        'original',
        '.gitignore',
      ),
    ).byteLength).toBe(16 * 1024 * 1024);
  });

  it('preserves recovery data when rollback filesystem operations fail', async () => {
    const rootDirectory = temporaryDirectory();
    const targetDirectory = path.join(
      rootDirectory,
      'rollback-permission-failure',
    );
    const generatedRootFiles = readdirSync(
      path.join(initializerRoot, 'templates/blank'),
      { withFileTypes: true },
    ).filter((entry) => entry.isFile()).map((entry) => outputName(
      entry.name,
    ));
    const [observableFile, slowFile, failureFile] = generatedRootFiles;
    if (
      observableFile === undefined
      || slowFile === undefined
      || failureFile === undefined
    ) {
      throw new Error('Expected at least three initializer root files');
    }
    mkdirSync(targetDirectory);
    writeFileSync(
      path.join(targetDirectory, slowFile),
      Buffer.alloc(64 * 1024 * 1024, 'x'),
    );
    mkdirSync(path.join(targetDirectory, failureFile));

    const generation = runCli(
      automationArguments(targetDirectory, '--no-install', '--force'),
      testRuntime(),
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    await makeTargetReadOnlyDuringPublication(
      targetDirectory,
      observableFile,
    );
    const error = await generation;

    try {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/recovery data/u);
      expect(existsSync(
        path.join(targetDirectory, observableFile),
      )).toBe(true);
      expect(
        readdirSync(targetDirectory).some((entry) =>
          entry.startsWith('.bridgekit-rollback-')),
      ).toBe(true);
    } finally {
      chmodSync(targetDirectory, 0o700);
    }
  });

  it('refuses the working tree even with force', async () => {
    await expect(runCli(
      automationArguments(process.cwd(), '--no-install', '--force'),
      testRuntime(),
    )).rejects.toThrow(/Refusing to generate into the working tree/u);
  });

  it('refuses a target reached through a symlinked parent', async () => {
    const rootDirectory = temporaryDirectory();
    const link = path.join(rootDirectory, 'working-tree-link');
    symlinkSync(process.cwd(), link, 'dir');

    await expect(runCli(
      automationArguments(
        path.join(link, 'generated-project'),
        '--no-install',
        '--force',
      ),
      testRuntime(),
    )).rejects.toThrow(/Refusing to generate into the working tree/u);
  });

  it('rejects an invalid package name through the executable', () => {
    const result = spawnInitializer(
      path.join(temporaryDirectory(), 'invalid-package'),
      '--template',
      'blank',
      '--name',
      'Invalid Package',
      '--display-name',
      'Invalid Package',
      '--no-install',
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Invalid npm package name/u);
  });

  it('rejects npm-reserved package names', () => {
    const result = spawnInitializer(
      path.join(temporaryDirectory(), 'reserved-package'),
      '--template',
      'blank',
      '--name',
      'node_modules',
      '--display-name',
      'Reserved Package',
      '--no-install',
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Invalid npm package name/u);
  });

  it('requires the template in non-interactive execution', () => {
    const result = spawnInitializer(
      path.join(temporaryDirectory(), 'missing-template'),
      '--name',
      '@acme/missing-template',
      '--display-name',
      'Missing Template',
      '--no-install',
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--template/u);
  });

  it('returns non-zero and leaves no target after install failure', () => {
    const rootDirectory = temporaryDirectory();
    const binDirectory = path.join(rootDirectory, 'bin');
    const targetDirectory = path.join(rootDirectory, 'install-failure');
    mkdirSync(binDirectory);
    writeFileSync(path.join(binDirectory, 'npm'), '#!/bin/sh\nexit 19\n');
    chmodSync(path.join(binDirectory, 'npm'), 0o755);
    const originalPath = process.env.PATH;

    const result = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        path.join(initializerRoot, 'src/index.ts'),
        ...automationArguments(targetDirectory),
      ],
      {
        cwd: initializerRoot,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDirectory}:${originalPath ?? ''}`,
        },
      },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/npm install failed with exit code 19/u);
    expect(existsSync(targetDirectory)).toBe(false);
  });

  it('returns non-zero for invalid non-interactive input without private paths', () => {
    const result = spawnInitializer(
      '--template',
      'unsupported',
      path.join(temporaryDirectory(), 'invalid-project'),
      '--name',
      '@acme/invalid-project',
      '--display-name',
      'Invalid Project',
      '--no-install',
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Unknown template: unsupported/u);
    expect(result.stderr).not.toContain(initializerRoot);
  });

  it('reports missing non-interactive values with a non-zero exit', () => {
    const result = spawnInitializer();

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Missing required values/u);
    expect(result.stderr).toMatch(/<directory>/u);
    expect(result.stderr).toMatch(/--name/u);
    expect(result.stderr).toMatch(/--display-name/u);
  });

  it('documents the stable automation flags without private paths', () => {
    const result = spawnInitializer('--help');

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/--template <template>/u);
    expect(result.stdout).toMatch(/--force/u);
    expect(result.stdout).toMatch(/--no-install/u);
    expect(result.stdout).toMatch(/--git/u);
    expect(result.stdout).not.toContain(initializerRoot);
  });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(
    path.join(tmpdir(), 'bridgekit-cli-'),
  );
  temporaryDirectories.push(directory);
  return directory;
}

function automationArguments(
  targetDirectory: string,
  ...arguments_: string[]
): string[] {
  return [
    targetDirectory,
    '--template',
    'blank',
    '--name',
    '@acme/automated-project',
    '--display-name',
    'Acme Automated Project',
    ...arguments_,
  ];
}

function testRuntime() {
  return {
    cwd: process.cwd(),
    input: new PassThrough(),
    interactive: false,
    output: new PassThrough(),
  };
}

function spawnInitializer(...arguments_: string[]) {
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      path.join(initializerRoot, 'src/index.ts'),
      ...arguments_,
    ],
    {
      cwd: initializerRoot,
      encoding: 'utf8',
    },
  );
  return {
    status: result.status,
    stderr: result.stderr,
    stdout: result.stdout,
  };
}

async function replacePublishedFiles(
  targetDirectory: string,
): Promise<void> {
  const environmentPath = path.join(targetDirectory, '.env.example');
  const gitignorePath = path.join(targetDirectory, '.gitignore');
  const movedGeneratedPath = path.join(
    path.dirname(targetDirectory),
    'generated-environment',
  );
  const movedGeneratedGitignorePath = path.join(
    path.dirname(targetDirectory),
    'generated-gitignore',
  );
  let replacedEnvironment = false;
  let replacedGitignore = false;
  const deadline = Date.now() + 2_000;
  while (!replacedEnvironment || !replacedGitignore) {
    if (!replacedEnvironment && existsSync(environmentPath)) {
      renameSync(environmentPath, movedGeneratedPath);
      writeFileSync(
        environmentPath,
        'replacement-owned-by-user\n',
      );
      replacedEnvironment = true;
    }
    if (
      !replacedGitignore
      && existsSync(gitignorePath)
      && readFileSync(gitignorePath).byteLength < 16 * 1024 * 1024
    ) {
      renameSync(gitignorePath, movedGeneratedGitignorePath);
      writeFileSync(
        gitignorePath,
        'replacement-owned-by-user\n',
      );
      replacedGitignore = true;
    }
    if (Date.now() >= deadline) {
      throw new Error('Timed out waiting for initializer publication');
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 1);
    });
  }
}

async function makeTargetReadOnlyDuringPublication(
  targetDirectory: string,
  observableFile: string,
): Promise<void> {
  const observedPath = path.join(targetDirectory, observableFile);
  const deadline = Date.now() + 2_000;
  for (;;) {
    if (existsSync(observedPath)) {
      chmodSync(targetDirectory, 0o500);
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error('Timed out waiting for initializer publication');
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 1);
    });
  }
}

function outputName(templateName: string): string {
  return templateName === 'gitignore' ? '.gitignore' : templateName;
}
