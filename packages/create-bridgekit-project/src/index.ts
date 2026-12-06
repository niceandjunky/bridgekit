#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  generateProject,
  type ProjectTemplate,
} from './generator.js';

interface CommandLineOptions {
  readonly directory: string;
  readonly displayName?: string;
  readonly install: boolean;
  readonly packageName: string;
  readonly template: ProjectTemplate;
}

export { generateProject } from './generator.js';
export type {
  GenerateProjectOptions,
  ProjectTemplate,
} from './generator.js';

async function main(arguments_: readonly string[]): Promise<void> {
  if (arguments_.includes('--help') || arguments_.includes('-h')) {
    printHelp();
    return;
  }

  const options = parseArguments(arguments_);
  await generateProject({
    directory: options.directory,
    displayName:
      options.displayName ??
      displayNameFromPackage(options.packageName),
    install: options.install,
    packageName: options.packageName,
    template: options.template,
  });
  process.stdout.write(
    `Created ${options.packageName} in ${path.resolve(options.directory)}\n`,
  );
}

function parseArguments(arguments_: readonly string[]): CommandLineOptions {
  let directory: string | undefined;
  let displayName: string | undefined;
  let install = true;
  let packageName: string | undefined;
  let template: ProjectTemplate = 'blank';
  const positional: string[] = [];

  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument === '--directory' || argument === '--dir') {
      directory = requireValue(arguments_, index, argument);
      index += 1;
    } else if (argument === '--name') {
      packageName = requireValue(arguments_, index, argument);
      index += 1;
    } else if (argument === '--display-name') {
      displayName = requireValue(arguments_, index, argument);
      index += 1;
    } else if (argument === '--no-install') {
      install = false;
    } else if (argument === '--install') {
      install = true;
    } else if (argument === '--template') {
      template = parseTemplate(
        requireValue(arguments_, index, argument),
      );
      index += 1;
    } else if (argument?.startsWith('-')) {
      throw new Error(`Unknown option: ${argument}`);
    } else if (argument !== undefined) {
      positional.push(argument);
    }
  }

  if (directory === undefined) {
    directory = positional.shift();
  }
  if (directory === undefined || directory.trim().length === 0) {
    throw new Error('A target directory is required');
  }
  if (positional.length > 0) {
    throw new Error(`Unexpected argument: ${positional[0]}`);
  }
  if (packageName === undefined || packageName.trim().length === 0) {
    throw new Error('--name is required');
  }

  return {
    directory,
    ...(displayName === undefined ? {} : { displayName }),
    install,
    packageName,
    template,
  };
}

function parseTemplate(value: string): ProjectTemplate {
  if (value === 'blank' || value === 'example') {
    return value;
  }
  throw new Error(`Unknown template: ${value}`);
}

function requireValue(
  arguments_: readonly string[],
  index: number,
  option: string,
): string {
  const value = arguments_[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`${option} requires a value`);
  }
  return value;
}

function displayNameFromPackage(packageName: string): string {
  const unscoped = packageName.split('/').at(-1) ?? packageName;
  return unscoped
    .split(/[-_.]+/u)
    .filter(Boolean)
    .map((word) => word[0]?.toUpperCase() + word.slice(1))
    .join(' ');
}

function printHelp(): void {
  process.stdout.write(`Usage:
  create-bridgekit-project <directory> --name <package-name> [options]

Options:
  --directory, --dir <path>  Target missing or empty directory
  --name <name>              Generated npm package name
  --display-name <name>      Human-readable project name
  --template <template>      Template to generate: blank or example (default: blank)
  --no-install               Generate without running npm install
  --install                  Run npm install and create package-lock.json
  --help, -h                 Show this help
`);
}

if (
  process.argv[1] !== undefined &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
