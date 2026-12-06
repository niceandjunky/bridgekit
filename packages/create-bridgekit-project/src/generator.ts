// SPDX-License-Identifier: Apache-2.0
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readlink,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

export interface GenerateProjectOptions {
  readonly directory: string;
  readonly displayName: string;
  readonly force?: boolean;
  readonly git?: boolean;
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

  await assertSafeTarget(
    targetDirectory,
    packageRoot,
    options.force === true,
    options.git === true,
  );
  const stagingDirectory = await mkdtemp(
    path.join(tmpdir(), 'bridgekit-project-stage-'),
  );
  try {
    await cp(templateRoot, stagingDirectory, {
      force: false,
      recursive: true,
    });
    await replaceTemplateValues(stagingDirectory, {
      __BRIDGEKIT_VERSION__: packageManifest.version,
      __DISPLAY_NAME__: displayName,
      __PACKAGE_NAME__: options.packageName,
    });
    await rename(
      path.join(stagingDirectory, 'gitignore'),
      path.join(stagingDirectory, '.gitignore'),
    );

    if (options.install) {
      await installDependencies(stagingDirectory);
    }
    if (options.git === true) {
      await initializeGit(stagingDirectory);
    }
    await publishProject(
      stagingDirectory,
      targetDirectory,
      options.force === true,
    );
  } finally {
    await rm(stagingDirectory, { force: true, recursive: true });
  }
}

async function assertSafeTarget(
  targetDirectory: string,
  packageRoot: string,
  force: boolean,
  git: boolean,
): Promise<void> {
  const cwd = await realpath(process.cwd());
  const resolvedPackageRoot = await realpath(packageRoot);
  const lexicalTarget = path.resolve(targetDirectory);
  const resolvedTarget = await resolveExistingAncestor(lexicalTarget);
  if (
    isSameOrAncestor(resolvedTarget, cwd)
    || isSameOrAncestor(resolvedTarget, resolvedPackageRoot)
    || (
      !isSameOrAncestor(cwd, lexicalTarget)
      && isSameOrAncestor(cwd, resolvedTarget)
    )
  ) {
    throw new Error(
      'Refusing to generate into the working tree or one of its parent directories',
    );
  }

  try {
    const targetStat = await lstat(targetDirectory);
    if (targetStat.isSymbolicLink()) {
      throw new Error('Target directory must not be a symbolic link');
    }
    if (!targetStat.isDirectory()) {
      throw new Error('Target exists and is not a directory');
    }
    if (!force && (await readdir(targetDirectory)).length > 0) {
      throw new Error(
        'Target directory is not empty; use --force to overwrite generated files',
      );
    }
    if (git && await pathExists(path.join(targetDirectory, '.git'))) {
      throw new Error(
        'Target directory already contains Git metadata; --git will not modify it',
      );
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

async function resolveExistingAncestor(
  filePath: string,
): Promise<string> {
  let current = path.resolve(filePath);
  const missing: string[] = [];
  for (;;) {
    try {
      const existing = await realpath(current);
      return path.join(existing, ...missing.reverse());
    } catch (error) {
      if (!isFileSystemError(error, 'ENOENT')) {
        throw error;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        throw error;
      }
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

function isSameOrAncestor(
  candidate: string,
  descendant: string,
): boolean {
  const relative = path.relative(candidate, descendant);
  return relative === '' || (
    relative !== '..'
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative)
  );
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
      throw new Error(
        `Unsupported template entry: ${path.relative(directory, entryPath)}`,
      );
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
  await runCommand(
    npmCommand(),
    ['install', '--package-lock=true'],
    directory,
    'inherit',
    'npm install',
  );
  try {
    await stat(path.join(directory, 'package-lock.json'));
  } catch (error) {
    throw new Error(
    'npm install completed without creating package-lock.json',
    { cause: error },
    );
  }
}

async function initializeGit(directory: string): Promise<void> {
  await runCommand(
    'git',
    ['init', '--quiet'],
    directory,
    'ignore',
    'git init',
  );
}

async function runCommand(
  command: string,
  arguments_: readonly string[],
  directory: string,
  stdio: 'ignore' | 'inherit',
  label: string,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      command,
      arguments_,
      {
        cwd: directory,
        env: process.env,
        stdio,
      },
    );
    child.once('error', (error) => {
      reject(new Error(`Unable to start ${label}`, { cause: error }));
    });
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(
        `${label} failed${signal === null
          ? ` with exit code ${String(code)}`
          : ` after signal ${signal}`}`,
      ));
    });
  });
}

interface PublishJournal {
  readonly backupDirectory: string;
  readonly createdDirectories: CreatedEntry[];
  readonly createdFiles: CreatedEntry[];
  readonly overwrittenFiles: string[];
}

interface CreatedEntry {
  readonly device: number;
  readonly inode: number;
  readonly relativePath: string;
}

async function publishProject(
  stagingDirectory: string,
  targetDirectory: string,
  force: boolean,
): Promise<void> {
  const targetExists = await pathExists(targetDirectory);
  if (targetExists) {
    const targetEntries = await readdir(targetDirectory);
    if (targetEntries.length > 0 && !force) {
      throw new Error(
        'Target directory is not empty; use --force to overwrite generated files',
      );
    }
    if (targetEntries.length === 0) {
      await publishCompleteTarget(
        stagingDirectory,
        targetDirectory,
        true,
      );
      return;
    }
  } else {
    await publishCompleteTarget(
      stagingDirectory,
      targetDirectory,
      false,
    );
    return;
  }
  const backupDirectory = await mkdtemp(
    path.join(tmpdir(), 'bridgekit-project-backup-'),
  );
  const journal: PublishJournal = {
    backupDirectory,
    createdDirectories: [],
    createdFiles: [],
    overwrittenFiles: [],
  };
  try {
    await publishEntries(
      stagingDirectory,
      targetDirectory,
      '',
      targetExists && force,
      journal,
    );
    await verifyCreatedEntries(targetDirectory, journal);
  } catch (error) {
    await rollbackPublish(targetDirectory, journal);
    throw error;
  } finally {
    await rm(backupDirectory, { force: true, recursive: true });
  }
}

async function publishCompleteTarget(
  stagingDirectory: string,
  targetDirectory: string,
  targetExists: boolean,
): Promise<void> {
  await mkdir(path.dirname(targetDirectory), { recursive: true });
  const publicationDirectory = await mkdtemp(
    path.join(path.dirname(targetDirectory), '.bridgekit-publish-'),
  );
  let committed = false;
  try {
    await cp(stagingDirectory, publicationDirectory, {
      recursive: true,
    });
    if (targetExists) {
      await rmdir(targetDirectory);
    }
    await rename(publicationDirectory, targetDirectory);
    committed = true;
  } finally {
    if (!committed) {
      await rm(publicationDirectory, {
        force: true,
        recursive: true,
      });
    }
  }
}

async function publishEntries(
  sourceDirectory: string,
  targetDirectory: string,
  relativeDirectory: string,
  overwriteExisting: boolean,
  journal: PublishJournal,
): Promise<void> {
  const sourcePath = path.join(sourceDirectory, relativeDirectory);
  for (const entry of await readdir(sourcePath, { withFileTypes: true })) {
    const relativePath = path.join(relativeDirectory, entry.name);
    const source = path.join(sourceDirectory, relativePath);
    const target = path.join(targetDirectory, relativePath);
    if (entry.isDirectory()) {
      if (await pathExists(target)) {
        const targetStat = await lstat(target);
        if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) {
          throw new Error(
            `Cannot overwrite non-directory with generated directory: ${relativePath}`,
          );
        }
        if (
          !overwriteExisting
          && !journal.createdDirectories.some(
            (entry) => entry.relativePath === relativePath,
          )
        ) {
          throw new Error(
            `Target changed during generation: ${relativePath}`,
          );
        }
      } else {
        await mkdir(target);
        journal.createdDirectories.push(
          await createdEntry(target, relativePath),
        );
      }
      await publishEntries(
        sourceDirectory,
        targetDirectory,
        relativePath,
        overwriteExisting,
        journal,
      );
      continue;
    }
    if (!entry.isFile() && !entry.isSymbolicLink()) {
      throw new Error(`Unsupported generated entry: ${relativePath}`);
    }
    if (await pathExists(target)) {
      if (!overwriteExisting) {
        throw new Error(
          `Target changed during generation: ${relativePath}`,
        );
      }
      const targetStat = await lstat(target);
      if (!targetStat.isFile() || targetStat.isSymbolicLink()) {
        throw new Error(
          `Cannot overwrite non-file with generated file: ${relativePath}`,
        );
      }
      const backup = path.join(journal.backupDirectory, relativePath);
      await mkdir(path.dirname(backup), { recursive: true });
      await cp(target, backup, { errorOnExist: true });
      journal.overwrittenFiles.push(relativePath);
    } else {
      if (entry.isSymbolicLink()) {
        await symlink(await readlink(source), target);
        journal.createdFiles.push(
          await createdEntry(target, relativePath),
        );
      } else {
        const reservedFile = await open(target, 'wx');
        const reservedStats = await reservedFile.stat();
        journal.createdFiles.push({
          device: reservedStats.dev,
          inode: reservedStats.ino,
          relativePath,
        });
        try {
          await reservedFile.chmod((await stat(source)).mode);
          await reservedFile.writeFile(await readFile(source));
        } finally {
          await reservedFile.close();
        }
      }
      continue;
    }
    if (entry.isSymbolicLink()) {
      await rm(target);
      await symlink(await readlink(source), target);
    } else {
      await cp(source, target, { force: true });
    }
  }
}

async function rollbackPublish(
  targetDirectory: string,
  journal: PublishJournal,
): Promise<void> {
  for (const entry of journal.createdFiles.reverse()) {
    const filePath = path.join(targetDirectory, entry.relativePath);
    if (await matchesCreatedEntry(filePath, entry)) {
      await rm(filePath, { force: true });
    }
  }
  for (const relativePath of journal.overwrittenFiles.reverse()) {
    await cp(
      path.join(journal.backupDirectory, relativePath),
      path.join(targetDirectory, relativePath),
      { force: true },
    );
  }
  for (const entry of journal.createdDirectories.reverse()) {
    const directory = path.join(targetDirectory, entry.relativePath);
    if (!await matchesCreatedEntry(directory, entry)) {
      continue;
    }
    try {
      await rmdir(directory);
    } catch (error) {
      if (!isFileSystemError(error, 'ENOTEMPTY')) {
        throw error;
      }
    }
  }
}

async function verifyCreatedEntries(
  targetDirectory: string,
  journal: PublishJournal,
): Promise<void> {
  const entries = [
    ...journal.createdFiles,
    ...journal.createdDirectories,
  ];
  for (const entry of entries) {
    if (!await matchesCreatedEntry(
      path.join(targetDirectory, entry.relativePath),
      entry,
    )) {
      throw new Error(
        `Target changed during generation: ${entry.relativePath}`,
      );
    }
  }
}

async function createdEntry(
  filePath: string,
  relativePath: string,
): Promise<CreatedEntry> {
  const entryStats = await lstat(filePath);
  return {
    device: entryStats.dev,
    inode: entryStats.ino,
    relativePath,
  };
}

async function matchesCreatedEntry(
  filePath: string,
  expected: CreatedEntry,
): Promise<boolean> {
  try {
    const entryStats = await lstat(filePath);
    return entryStats.dev === expected.device
      && entryStats.ino === expected.inode;
  } catch (error) {
    if (isFileSystemError(error, 'ENOENT')) {
      return false;
    }
    throw error;
  }
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await lstat(filePath);
    return true;
  } catch (error) {
    if (isFileSystemError(error, 'ENOENT')) {
      return false;
    }
    throw error;
  }
}

function isFileSystemError(
  error: unknown,
  code: string,
): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error && error.code === code;
}

function npmCommand(): string {
  return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

function validatePackageName(packageName: string): void {
  const validPackageName =
    /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
  const unscopedName = packageName.split('/').at(-1);
  if (
    packageName.length > 214 ||
    !validPackageName.test(packageName) ||
    unscopedName === 'node_modules' ||
    unscopedName === 'favicon.ico'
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
