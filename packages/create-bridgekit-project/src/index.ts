#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli } from './cli.js';

export { generateProject } from './generator.js';
export type {
  GenerateProjectOptions,
  ProjectTemplate,
} from './generator.js';

if (
  process.argv[1] !== undefined &&
  realpathSync(path.resolve(process.argv[1]))
    === realpathSync(fileURLToPath(import.meta.url))
) {
  runCli(process.argv.slice(2), {
    cwd: process.cwd(),
    input: process.stdin,
    interactive: process.stdin.isTTY === true,
    output: process.stdout,
  }).catch((error: unknown) => {
    const message = printableError(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}

function printableError(error: unknown): string {
  if (
    error instanceof Error
    && 'code' in error
    && error.code !== undefined
  ) {
    return 'File system operation failed. Check target permissions and try again.';
  }
  return error instanceof Error ? error.message : String(error);
}
