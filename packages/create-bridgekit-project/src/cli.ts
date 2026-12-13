// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  generateProject,
  parseProjectTemplate,
  type ProjectTemplate,
} from './generator.js';

export interface CliRuntime {
  readonly cwd: string;
  readonly input: NodeJS.ReadableStream;
  readonly interactive: boolean;
  readonly output: NodeJS.WritableStream;
}

interface ParsedArguments {
  readonly directory?: string;
  readonly displayName?: string;
  readonly force: boolean;
  readonly git: boolean;
  readonly install: boolean;
  readonly packageName?: string;
  readonly template?: ProjectTemplate;
}

interface CompleteArguments {
  readonly directory: string;
  readonly displayName: string;
  readonly force: boolean;
  readonly git: boolean;
  readonly install: boolean;
  readonly packageName: string;
  readonly template: ProjectTemplate;
}

export async function runCli(
  arguments_: readonly string[],
  runtime: CliRuntime,
): Promise<void> {
  if (arguments_.includes('--help') || arguments_.includes('-h')) {
    runtime.output.write(helpText());
    return;
  }

  const parsed = parseArguments(arguments_);
  const options = runtime.interactive
    ? await completeInteractively(parsed, runtime)
    : completeNonInteractively(parsed);
  const directory = path.resolve(runtime.cwd, options.directory);

  await generateProject({
    directory,
    displayName: options.displayName,
    force: options.force,
    git: options.git,
    install: options.install,
    packageName: options.packageName,
    template: options.template,
  });
  runtime.output.write(`Created ${options.packageName} in ${directory}\n`);
}

async function completeInteractively(
  parsed: ParsedArguments,
  runtime: CliRuntime,
): Promise<CompleteArguments> {
  const prompt = createInterface({
    input: runtime.input,
    output: runtime.output,
    terminal: false,
  });
  try {
    const directory = parsed.directory ?? await prompt.question(
      'Target directory: ',
    );
    const template = parsed.template
      ?? await promptTemplate(prompt, runtime.output);
    const packageName = parsed.packageName ?? await prompt.question(
      'npm package name: ',
    );
    const displayName = parsed.displayName ?? await prompt.question(
      'Display name: ',
    );
    return {
      directory: requireAnswer(directory, 'Target directory'),
      displayName: requireAnswer(displayName, 'Display name'),
      force: parsed.force,
      git: parsed.git,
      install: parsed.install,
      packageName: requireAnswer(packageName, 'npm package name'),
      template,
    };
  } finally {
    prompt.close();
  }
}

async function promptTemplate(
  prompt: ReturnType<typeof createInterface>,
  output: NodeJS.WritableStream,
): Promise<ProjectTemplate> {
  output.write('\nChoose a template:\n');
  output.write('  1. Blank Starter\n');
  output.write('  2. HR/Learning Example\n');
  for (;;) {
    const selection = (await prompt.question('Template [1-2]: ')).trim();
    if (selection === '1') {
      return 'blank';
    }
    if (selection === '2') {
      return 'example';
    }
    output.write('Please choose 1 or 2.\n');
  }
}

function completeNonInteractively(
  parsed: ParsedArguments,
): CompleteArguments {
  const {
    directory,
    displayName,
    packageName,
  } = parsed;
  const missing: string[] = [];
  if (directory === undefined || directory.trim().length === 0) {
    missing.push('<directory>');
  }
  if (packageName === undefined || packageName.trim().length === 0) {
    missing.push('--name');
  }
  if (displayName === undefined || displayName.trim().length === 0) {
    missing.push('--display-name');
  }
  if (parsed.template === undefined) {
    missing.push('--template');
  }
  if (
    missing.length === 0
    && directory !== undefined
    && displayName !== undefined
    && packageName !== undefined
    && parsed.template !== undefined
  ) {
    return {
      directory,
      displayName,
      force: parsed.force,
      git: parsed.git,
      install: parsed.install,
      packageName,
      template: parsed.template,
    };
  }
  throw new Error(
    `Missing required value${missing.length === 1 ? '' : 's'}: `
    + missing.join(', '),
  );
}

function parseArguments(arguments_: readonly string[]): ParsedArguments {
  let directory: string | undefined;
  let displayName: string | undefined;
  let force = false;
  let git = false;
  let install = true;
  let packageName: string | undefined;
  let template: ProjectTemplate | undefined;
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
    } else if (argument === '--git') {
      git = true;
    } else if (argument === '--force') {
      force = true;
    } else if (argument === '--template') {
      template = parseProjectTemplate(
        requireValue(arguments_, index, argument),
      );
      index += 1;
    } else if (argument?.startsWith('-')) {
      throw new Error(`Unknown option: ${argument}`);
    } else if (argument !== undefined) {
      positional.push(argument);
    }
  }

  directory ??= positional.shift();
  if (positional.length > 0) {
    throw new Error(`Unexpected argument: ${positional[0]}`);
  }
  return {
    ...(directory === undefined ? {} : { directory }),
    ...(displayName === undefined ? {} : { displayName }),
    force,
    git,
    install,
    ...(packageName === undefined ? {} : { packageName }),
    ...(template === undefined ? {} : { template }),
  };
}

function requireValue(
  arguments_: readonly string[],
  index: number,
  option: string,
): string {
  const value = arguments_[index + 1];
  if (
    value === undefined
    || value.startsWith('--')
    || value.trim().length === 0
  ) {
    throw new Error(`${option} requires a value`);
  }
  return value;
}

function requireAnswer(value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(`${label} is required`);
  }
  return trimmed;
}

export function helpText(): string {
  return `Usage:
  create-bridgekit-project [directory] --name <package-name> --display-name <label> [options]

Running with missing values in an interactive terminal prompts for:
  target directory, template, npm package name, and display name.

Options:
  --directory, --dir <path>  Target missing or empty directory
  --name <name>              Generated npm package name
  --display-name <name>      Human-readable project name
  --template <template>      Template: blank or example
  --force                    Overwrite non-documentation template files in an occupied target
  --no-install               Skip npm install and lockfile generation
  --install                  Run npm install and create package-lock.json
  --git                      Initialize a Git repository after generation
  --help, -h                 Show this help
`;
}
