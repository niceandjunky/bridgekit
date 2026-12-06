// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);

describe('packed package consumer', () => {
  it('installs and verifies public packages plus generated Blank and Example projects', () => {
    const output = execFileSync(
      'npm',
      ['run', 'package:smoke', '--silent'],
      {
        cwd: repositoryRoot,
        encoding: 'utf8',
        env: {
          ...process.env,
          MOCK_OUTBOUND: 'true',
        },
        timeout: 300_000,
      },
    );

    expect(output.trim().split('\n')).toContain(
      'Bridgekit package smoke passed.',
    );
  }, 300_000);
});
