// SPDX-License-Identifier: Apache-2.0
import {
  cp,
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export interface GenerateProjectOptions {
  readonly directory: string;
  readonly displayName: string;
  readonly install: boolean;
  readonly packageName: string;
  readonly template?: ProjectTemplate;
}

export type ProjectTemplate = 'blank' | 'example';

export function parseProjectTemplate(value: string): ProjectTemplate {
  if (value === 'blank' || value === 'example') {
    return value;
  }
  throw new Error(`Unknown template: ${value}`);
}

export async function generateProject(
  options: GenerateProjectOptions,
): Promise<void> {
  validatePackageName(options.packageName);
  const displayName = validateDisplayName(options.displayName);

  const packageRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
  );
  const template = parseProjectTemplate(options.template ?? 'blank');
  const templateRoot = path.join(packageRoot, `templates/${template}`);
  const targetDirectory = path.resolve(options.directory);
  const packageManifest = JSON.parse(
    await readFile(path.join(packageRoot, 'package.json'), 'utf8'),
  ) as { version: string };

  await assertEmptyTarget(targetDirectory);
  await mkdir(targetDirectory, { recursive: true });
  await cp(templateRoot, targetDirectory, {
    force: false,
    recursive: true,
  });
  await replaceTemplateValues(targetDirectory, {
    __BRIDGEKIT_VERSION__: packageManifest.version,
    __DISPLAY_NAME__: displayName,
    __PACKAGE_NAME__: options.packageName,
  });
  await rename(
    path.join(targetDirectory, 'gitignore'),
    path.join(targetDirectory, '.gitignore'),
  );

  if (options.install) {
    await installDependencies(targetDirectory);
  }
}

async function assertEmptyTarget(targetDirectory: string): Promise<void> {
  try {
    const targetStat = await stat(targetDirectory);
    if (!targetStat.isDirectory()) {
      throw new Error(`Target is not a directory: ${targetDirectory}`);
    }
    if ((await readdir(targetDirectory)).length > 0) {
      throw new Error(`Target directory is not empty: ${targetDirectory}`);
    }
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return;
    }
    throw error;
  }
}

async function replaceTemplateValues(
  directory: string,
  replacements: Readonly<Record<string, string>>,
): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await replaceTemplateValues(entryPath, replacements);
      continue;
    }
    if (!entry.isFile()) {
      throw new Error(`Unsupported template entry: ${entryPath}`);
    }

    const original = await readFile(entryPath, 'utf8');
    let substituted = original;
    for (const [placeholder, value] of Object.entries(replacements)) {
      const replacement = path.extname(entryPath) === '.json'
        ? JSON.stringify(value).slice(1, -1)
        : value;
      substituted = substituted.replaceAll(placeholder, replacement);
    }
    if (substituted !== original) {
      await writeFile(entryPath, substituted);
    }
  }
}

async function installDependencies(directory: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      npmCommand(),
      ['install', '--package-lock=true'],
      {
        cwd: directory,
        env: process.env,
        stdio: 'inherit',
      },
    );
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(
        `npm install failed${signal === null
          ? ` with exit code ${String(code)}`
          : ` after signal ${signal}`}`,
      ));
    });
  });
  try {
    await stat(path.join(directory, 'package-lock.json'));
  } catch (error) {
    throw new Error(
    'npm install completed without creating package-lock.json',
    { cause: error },
    );
  }
}

function npmCommand(): string {
  return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

function validatePackageName(packageName: string): void {
  const validPackageName =
    /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
  if (
    packageName.length > 214 ||
    !validPackageName.test(packageName)
  ) {
    throw new Error(`Invalid npm package name: ${packageName}`);
  }
}

function validateDisplayName(displayName: string): string {
  const trimmed = displayName.trim();
  if (trimmed.length === 0) {
    throw new Error('Display name must not be empty');
  }
  const hasControlCharacter = [...trimmed].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 31 || codePoint === 127;
  });
  if (trimmed.length > 200 || hasControlCharacter) {
    throw new Error('Display name must be 1-200 printable characters');
  }
  return trimmed;
}
