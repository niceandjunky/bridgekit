// SPDX-License-Identifier: Apache-2.0
import {
  cp,
  link,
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
  const documentationRoot = clientDocumentationRoot(packageRoot);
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
    const documentationPaths = await copyClientDocumentation(
      documentationRoot,
      stagingDirectory,
      template,
    );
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
      documentationPaths,
    );
  } finally {
    await rm(stagingDirectory, { force: true, recursive: true });
  }

  function clientDocumentationRoot(packageRoot: string): string {
    const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
    return path.basename(moduleDirectory) === 'src'
      ? path.resolve(packageRoot, '../../docs/client-project')
      : path.join(packageRoot, 'dist/client-docs');
  }

  interface ClientDocumentationManifest {
    readonly common: readonly string[];
    readonly templates: Readonly<Record<ProjectTemplate, readonly string[]>>;
  }

  async function copyClientDocumentation(
    documentationRoot: string,
    stagingDirectory: string,
    template: ProjectTemplate,
  ): Promise<readonly string[]> {
    const manifest = JSON.parse(
      await readFile(path.join(documentationRoot, 'manifest.json'), 'utf8')
        .catch((error) => {
          throw new Error(
            'Client documentation payload is missing its manifest',
            { cause: error },
          );
        }),
    ) as unknown;
    if (!isClientDocumentationManifest(manifest)) {
      throw new Error('Client documentation manifest is invalid');
    }

    const configuredDirectories = [
      ...manifest.common,
      ...manifest.templates[template],
    ];
    const sourceDirectories = await Promise.all(
      configuredDirectories.map(async (relativeDirectory) => {
        const sourceDirectory = path.resolve(documentationRoot, relativeDirectory);
        const relativeSource = path.relative(documentationRoot, sourceDirectory);
        if (
          relativeSource.startsWith('..')
          || path.isAbsolute(relativeSource)
        ) {
          throw new Error(
            `Client documentation source escapes its payload: ${relativeDirectory}`,
          );
        }
        const metadata = await stat(sourceDirectory).catch((error) => {
          throw new Error(
            `Missing client documentation folder: ${relativeDirectory}`,
            { cause: error },
          );
        });
        if (!metadata.isDirectory()) {
          throw new Error(
            `Client documentation source is not a folder: ${relativeDirectory}`,
          );
        }
        const files = await listFiles(sourceDirectory);
        if (files.length === 0) {
          throw new Error(
            `Client documentation folder is empty: ${relativeDirectory}`,
          );
        }
        return { files, sourceDirectory };
      }),
    );

    const documentationPaths = new Set<string>();
    for (const { files } of sourceDirectories) {
      for (const relativePath of files) {
        if (documentationPaths.has(relativePath)) {
          throw new Error(
            `Client documentation collision for generated path: ${relativePath}`,
          );
        }
        documentationPaths.add(relativePath);
      }
    }
    for (const relativePath of documentationPaths) {
      if (await pathExists(path.join(stagingDirectory, relativePath))) {
        throw new Error(
          `Client documentation collides with template path: ${relativePath}`,
        );
      }
    }
    for (const { sourceDirectory } of sourceDirectories) {
      await copyDirectoryContents(sourceDirectory, stagingDirectory);
    }
    return [...documentationPaths].sort();
  }

  async function copyDirectoryContents(
    sourceDirectory: string,
    targetDirectory: string,
  ): Promise<void> {
    for (const entry of await readdir(sourceDirectory, { withFileTypes: true })) {
      const source = path.join(sourceDirectory, entry.name);
      const target = path.join(targetDirectory, entry.name);
      if (entry.isDirectory()) {
        await mkdir(target, { recursive: true });
        await copyDirectoryContents(source, target);
      } else if (entry.isFile()) {
        await cp(source, target, {
          errorOnExist: true,
          force: false,
        });
      } else {
        throw new Error(`Unsupported client documentation entry: ${source}`);
      }
    }
  }

  function isClientDocumentationManifest(
    value: unknown,
  ): value is ClientDocumentationManifest {
    if (value === null || typeof value !== 'object') {
      return false;
    }
    const candidate = value as {
      common?: unknown;
      templates?: unknown;
    };
    if (
      !isStringArray(candidate.common)
      || candidate.common.length === 0
      || candidate.templates === null
      || typeof candidate.templates !== 'object'
    ) {
      return false;
    }
    const templates = candidate.templates as Record<string, unknown>;
    return isStringArray(templates.blank)
      && templates.blank.length > 0
      && isStringArray(templates.example)
      && templates.example.length > 0;
  }

  function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value)
      && value.every((entry) => typeof entry === 'string' && entry.length > 0);
  }

  async function listFiles(directory: string): Promise<string[]> {
    const files: string[] = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(`Unsupported client documentation symlink: ${entryPath}`);
      }
      if (entry.isDirectory()) {
        files.push(
          ...(await listFiles(entryPath))
            .map((file) => path.join(entry.name, file)),
        );
      } else if (entry.isFile()) {
        files.push(entry.name);
      } else {
        throw new Error(`Unsupported client documentation entry: ${entryPath}`);
      }
    }
    return files;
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
  readonly overwrittenFiles: OverwrittenEntry[];
}

interface CreatedEntry {
  readonly device: number;
  readonly inode: number;
  readonly relativePath: string;
}

interface OverwrittenEntry extends CreatedEntry {
  generatedIdentity?: CreatedEntry;
}

interface RollbackResult {
  readonly error?: Error;
  readonly preserve: boolean;
}

async function publishProject(
  stagingDirectory: string,
  targetDirectory: string,
  force: boolean,
  documentationPaths: readonly string[],
): Promise<void> {
  const targetExists = await pathExists(targetDirectory);
  if (targetExists) {
    for (const relativePath of documentationPaths) {
      if (await pathExists(path.join(targetDirectory, relativePath))) {
        throw new Error(
          `Refusing to overwrite existing generated documentation: ${relativePath}`,
        );
      }
    }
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
    path.join(targetDirectory, '.bridgekit-rollback-'),
  );
  const journal: PublishJournal = {
    backupDirectory,
    createdDirectories: [],
    createdFiles: [],
    overwrittenFiles: [],
  };
  let preserveRollback = false;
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
    const rollback = await rollbackPublish(targetDirectory, journal);
    preserveRollback = rollback.preserve;
    if (preserveRollback) {
      throw new Error(
        `Generation failed; recovery data remains in a hidden .bridgekit-rollback-* directory inside the target${rollback.error === undefined
          ? ''
          : ` (${rollback.error.message})`}`,
        { cause: error },
      );
    }
    throw error;
  } finally {
    if (!preserveRollback) {
      await rm(backupDirectory, { force: true, recursive: true });
    }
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
      const originalIdentity = await createdEntry(target, relativePath);
      const backup = originalBackupPath(journal, relativePath);
      await mkdir(path.dirname(backup), { recursive: true });
      await cp(target, backup, { errorOnExist: true });
      journal.overwrittenFiles.push(originalIdentity);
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
      const overwritten = journal.overwrittenFiles.at(-1);
      if (overwritten !== undefined) {
        overwritten.generatedIdentity = await createdEntry(
          target,
          relativePath,
        );
      }
    } else {
      await cp(source, target, { force: true });
      const overwritten = journal.overwrittenFiles.at(-1);
      if (overwritten !== undefined) {
        overwritten.generatedIdentity = await createdEntry(
          target,
          relativePath,
        );
      }
    }
  }
}

async function rollbackPublish(
  targetDirectory: string,
  journal: PublishJournal,
): Promise<RollbackResult> {
  let preserveRollback = false;
  let recoveryError: Error | undefined;
  for (const entry of journal.createdFiles.reverse()) {
    const attempt = await attemptRollback(() => rollbackCreatedEntry(
      targetDirectory,
      journal,
      entry,
      false,
    ));
    preserveRollback = attempt.preserve || preserveRollback;
    recoveryError ??= attempt.error;
  }
  for (const entry of journal.overwrittenFiles.reverse()) {
    const attempt = await attemptRollback(() => rollbackCreatedEntry(
      targetDirectory,
      journal,
      entry.generatedIdentity ?? entry,
      true,
      entry.relativePath,
    ));
    preserveRollback = attempt.preserve || preserveRollback;
    recoveryError ??= attempt.error;
  }
  for (const entry of journal.createdDirectories.reverse()) {
    const attempt = await attemptRollback(() => rollbackCreatedEntry(
      targetDirectory,
      journal,
      entry,
      false,
    ));
    preserveRollback = attempt.preserve || preserveRollback;
    recoveryError ??= attempt.error;
  }
  return {
    ...(recoveryError === undefined ? {} : { error: recoveryError }),
    preserve: preserveRollback,
  };
}

async function attemptRollback(
  rollback: () => Promise<boolean>,
): Promise<RollbackResult> {
  try {
    return { preserve: await rollback() };
  } catch (error) {
    return {
      error: error instanceof Error
        ? error
        : new Error(String(error)),
      preserve: true,
    };
  }
}

async function rollbackCreatedEntry(
  targetDirectory: string,
  journal: PublishJournal,
  expected: CreatedEntry,
  restoreOriginal: boolean,
  originalRelativePath = expected.relativePath,
): Promise<boolean> {
  const livePath = path.join(targetDirectory, expected.relativePath);
  const quarantinePath = path.join(
    journal.backupDirectory,
    'rollback',
    expected.relativePath,
  );
  await mkdir(path.dirname(quarantinePath), { recursive: true });
  try {
    await rename(livePath, quarantinePath);
  } catch (error) {
    if (isFileSystemError(error, 'ENOENT')) {
      if (!restoreOriginal) {
        return false;
      }
      try {
        await cp(
          originalBackupPath(journal, originalRelativePath),
          livePath,
          {
            errorOnExist: true,
            force: false,
          },
        );
        return false;
      } catch (restoreError) {
        if (isFileSystemError(restoreError, 'EEXIST')) {
          return true;
        }
        throw restoreError;
      }
    }
    if (restoreOriginal) {
      await restoreOriginalInPlace(
        livePath,
        originalBackupPath(journal, originalRelativePath),
        expected,
        error,
      );
    }
    throw error;
  }

  if (!await matchesCreatedEntry(quarantinePath, expected)) {
    const restored = await restoreQuarantinedEntry(
      quarantinePath,
      livePath,
    );
    return restoreOriginal || !restored;
  }
  if (!restoreOriginal) {
    try {
      const stats = await lstat(quarantinePath);
      if (stats.isDirectory()) {
        await rmdir(quarantinePath);
      } else {
        await rm(quarantinePath);
      }
      return false;
    } catch (error) {
      if (!isFileSystemError(error, 'ENOTEMPTY')) {
        throw error;
      }
      return !(await restoreQuarantinedEntry(
        quarantinePath,
        livePath,
      ));
    }
  }

  const backup = originalBackupPath(journal, originalRelativePath);
  try {
    await cp(backup, livePath, {
      errorOnExist: true,
      force: false,
    });
    await rm(quarantinePath);
    return false;
  } catch (error) {
    const quarantinePreserved = !(await restoreQuarantinedEntry(
      quarantinePath,
      livePath,
    ));
    if (quarantinePreserved) {
      return true;
    }
    throw error;
  }
}

async function restoreOriginalInPlace(
  livePath: string,
  backupPath: string,
  expected: CreatedEntry,
  rollbackError: unknown,
): Promise<void> {
  try {
    const liveStats = await lstat(livePath);
    if (
      !liveStats.isFile()
      || liveStats.isSymbolicLink()
      || liveStats.dev !== expected.device
      || liveStats.ino !== expected.inode
    ) {
      return;
    }
    await cp(backupPath, livePath, { force: true });
  } catch (restoreError) {
    if (isFileSystemError(restoreError, 'ENOENT')) {
      return;
    }
    const rollbackMessage = rollbackError instanceof Error
      ? rollbackError.message
      : String(rollbackError);
    const restoreMessage = restoreError instanceof Error
      ? restoreError.message
      : String(restoreError);
    throw new AggregateError(
      [rollbackError, restoreError],
      `Rollback failed (${rollbackMessage}); restoring the original failed (${restoreMessage})`,
      { cause: restoreError },
    );
  }
}

async function restoreQuarantinedEntry(
  quarantinePath: string,
  livePath: string,
): Promise<boolean> {
  try {
    const quarantinedStats = await lstat(quarantinePath);
    if (quarantinedStats.isDirectory()) {
      await mkdir(livePath);
      await cp(quarantinePath, livePath, {
        errorOnExist: true,
        force: false,
        recursive: true,
      });
      await rm(quarantinePath, { recursive: true });
    } else {
      await link(quarantinePath, livePath);
      await rm(quarantinePath);
    }
    return true;
  } catch (error) {
    if (
      isFileSystemError(error, 'ENOENT')
      || isFileSystemError(error, 'EEXIST')
      || isFileSystemError(error, 'ENOTEMPTY')
    ) {
      return false;
    }
    throw error;
  }
}

function originalBackupPath(
  journal: PublishJournal,
  relativePath: string,
): string {
  return path.join(
    journal.backupDirectory,
    'original',
    relativePath,
  );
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
