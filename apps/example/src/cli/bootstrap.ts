// SPDX-License-Identifier: Apache-2.0
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import {
  openReadOnlySyncBootstrapInspection,
  SyncBootstrapInspectionError,
  SyncBootstrapOperatorService,
  type SyncBootstrapCases,
  type SyncBootstrapStatus,
} from '@niceandjunky/bridgekit-engine';

const PROCESS_NAME = 'hr-employees-learning';

export interface BootstrapCliIo {
  out(text: string): void;
  error(text: string): void;
}

const USAGE = [
  'Usage: bootstrap <command> [--bootstrap-run-id <id>]',
  '',
  'Commands:',
  '  status  Show the selected Sync Bootstrap run',
  '  cases   List the selected run\'s current review cases',
  '',
  'Without --bootstrap-run-id the latest hr-employees-learning run',
  '(by started_at, then row order) is selected.',
].join('\n');

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function resolveAppDatabaseOptions(
  environment: Readonly<Record<string, string | undefined>>,
): {
  driver: 'sqlite';
  connection: string;
} {
  const connectionType = environment.APP_CONNECTION_TYPE;
  if (connectionType === undefined || connectionType.trim() === '') {
    throw new SyncBootstrapInspectionError('APP_CONNECTION_TYPE is required');
  }
  if (connectionType !== 'sqlite') {
    throw new SyncBootstrapInspectionError(
      'APP_CONNECTION_TYPE must be sqlite; ' +
        'APP api connections are not supported',
    );
  }
  for (const variable of ['APP_API_URL', 'APP_API_TOKEN'] as const) {
    const value = environment[variable];
    if (value !== undefined && value.trim() !== '') {
      throw new SyncBootstrapInspectionError(
        `${variable} must be empty for the sqlite APP connection; ` +
          'remove it to disambiguate the connection',
      );
    }
  }
  const connectionString = environment.APP_CONNECTION_STRING;
  if (connectionString === undefined || connectionString.trim() === '') {
    throw new SyncBootstrapInspectionError(
      'APP_CONNECTION_STRING is required for the sqlite APP connection',
    );
  }
  if (connectionString.trim() === ':memory:') {
    throw new SyncBootstrapInspectionError(
      'APP_CONNECTION_STRING points at an in-memory database, which ' +
        'cannot be inspected; use the SQLite file the engine writes to',
    );
  }
  return {
    driver: 'sqlite',
    connection: path.resolve(process.cwd(), connectionString.trim()),
  };
}

function formatBootstrapStatus(status: SyncBootstrapStatus): string {
  const lines = [
    `Bootstrap run ${status.bootstrapRunId}`,
    `  Process:          ${status.processName}`,
    `  Phase:            ${status.phase}`,
    `  Sync run:         ${status.syncRunId}`,
    `  Started at:       ${status.startedAt}`,
    `  Completed at:     ${status.completedAt ?? '(not completed)'}`,
    `  Source snapshot:  ${status.sourceSnapshotId ?? '(none)'}` +
      ` (${status.sourceSystemId})`,
    `  Target snapshot:  ${status.targetSnapshotId ?? '(none)'}` +
      ` (${status.targetSystemId})`,
    `  Review cases:     ${status.reviewCounts.current} current ` +
      `(${status.reviewCounts.open} open, ` +
      `${status.reviewCounts.resolved} resolved)`,
  ];
  if (status.errorMessage !== undefined) {
    lines.push(`  Error:            ${status.errorMessage}`);
  }
  if (status.schedule.registered) {
    const wasEnabled = status.schedule.wasEnabledBeforeBootstrap;
    lines.push(
      `  Schedule:         ${status.schedule.enabled === true
        ? 'enabled'
        : 'disabled'}` +
        (wasEnabled === undefined
          ? ''
          : ` (enabled before Bootstrap: ${wasEnabled ? 'yes' : 'no'})`),
      `  Next due at:      ${status.schedule.nextDueAt ?? '(unknown)'}`,
    );
  } else {
    lines.push('  Schedule:         (not registered)');
  }
  return lines.join('\n');
}

function formatBootstrapCases(result: SyncBootstrapCases): string {
  if (result.cases.length === 0) {
    return `No current review cases for Bootstrap run ${result.bootstrapRunId}`;
  }
  const lines = [
    `Review cases for Bootstrap run ${result.bootstrapRunId} ` +
      `(${result.cases.length} current)`,
  ];
  for (const reviewCase of result.cases) {
    lines.push(
      `- ${reviewCase.caseId} [${reviewCase.state}] ` +
        `${reviewCase.systemId}/${reviewCase.externalId}`,
      `    Reason:      ${reviewCase.reason}`,
      `    Outcome:     ${reviewCase.outcome ?? '(none)'}`,
      `    Candidates:  ${reviewCase.candidateRecordIds.length === 0
        ? '(none)'
        : reviewCase.candidateRecordIds.join(', ')}`,
      `    Snapshot:    ${reviewCase.snapshotStatus}`,
      `    Proposal:    ${reviewCase.proposalKind}`,
    );
  }
  return lines.join('\n');
}

export function runBootstrapCli(
  argv: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
  io: BootstrapCliIo,
): number {
  let command: string | undefined;
  let bootstrapRunId: string | undefined;
  try {
    const parsed = parseArgs({
      args: [...argv],
      options: {
        'bootstrap-run-id': { type: 'string' },
      },
      allowPositionals: true,
    });
    command = parsed.positionals[0];
    bootstrapRunId = parsed.values['bootstrap-run-id'];
  } catch (error) {
    io.error(errorMessage(error));
    io.error(USAGE);
    return 1;
  }
  if (command !== 'status' && command !== 'cases') {
    io.error(command === undefined
      ? 'A command is required'
      : `Unknown command: ${command}`);
    io.error(USAGE);
    return 1;
  }

  try {
    const persistence = openReadOnlySyncBootstrapInspection(
      resolveAppDatabaseOptions(environment),
    );
    try {
      const service = new SyncBootstrapOperatorService(persistence);
      const options = bootstrapRunId === undefined
        ? {}
        : { bootstrapRunId };
      if (command === 'status') {
        io.out(formatBootstrapStatus(service.getStatus(PROCESS_NAME, options)));
      } else {
        io.out(formatBootstrapCases(service.listCases(PROCESS_NAME, options)));
      }
      return 0;
    } finally {
      persistence.close();
    }
  } catch (error) {
    io.error(`bootstrap ${command} failed: ${errorMessage(error)}`);
    return 1;
  }
}

const executedScript = process.argv[1];
if (executedScript !== undefined &&
    import.meta.url === pathToFileURL(realpathSync(executedScript)).href) {
  process.exitCode = runBootstrapCli(process.argv.slice(2), process.env, {
    out: (text) => process.stdout.write(`${text}\n`),
    error: (text) => process.stderr.write(`${text}\n`),
  });
}
