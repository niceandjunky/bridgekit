// SPDX-License-Identifier: Apache-2.0
import { realpathSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import {
  openReadOnlySyncBootstrapInspection,
  openSyncBootstrapOperatorPersistence,
  SyncBootstrapOperatorService,
  type SyncBootstrapCases,
  type SyncBootstrapRefresh,
  type SyncBootstrapStatus,
} from '@niceandjunky/bridgekit-engine';
import {
  validateAppSqliteConnection,
  validateSystemConfigs,
} from '../env.js';
import {
  bridgekitSystemRegistry,
} from '../systems/contribution.js';
import {
  personEmployeeEntityPersistence,
} from '../systems/app/entity-persistence.js';
import {
  getPersonEmployeeRegistry,
} from '../systems/contracts/person-employee.registry.js';
import {
  createSyncBootstrapRefreshProcess,
} from '../systems/bootstrap-process.js';

const PROCESS_NAME = 'hr-employees-learning';

export interface BootstrapCliIo {
  out(text: string): void;
  error(text: string): void;
}

const USAGE = [
  'Usage: bootstrap <command> [--bootstrap-run-id <id>]',
  '       bootstrap refresh (--source | --target) ' +
    '[--bootstrap-run-id <id>]',
  '',
  'Commands:',
  '  status  Show the selected Sync Bootstrap run',
  '  cases   List the selected run\'s current review cases',
  '  refresh Repoll one snapshot and recalculate the selected run',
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
  const connection = validateAppSqliteConnection(environment);
  if (connection.connectionString === ':memory:') {
    throw new Error(
      'APP_CONNECTION_STRING points at an in-memory database, which ' +
        'cannot be inspected; use the SQLite file the engine writes to',
    );
  }
  return {
    driver: 'sqlite',
    connection: connection.connectionString,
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

function formatBootstrapRefresh(result: SyncBootstrapRefresh): string {
  const sourceArrow =
    `${result.before.sourceSnapshotId ?? '(none)'} -> ` +
    `${result.after.sourceSnapshotId ?? '(none)'}`;
  const targetArrow =
    `${result.before.targetSnapshotId ?? '(none)'} -> ` +
    `${result.after.targetSnapshotId ?? '(none)'}`;
  return [
    `Bootstrap refresh ${result.snapshot} for ${result.bootstrapRunId}`,
    `  Phase:            ${result.before.phase} -> ${result.after.phase}`,
    `  Source snapshot:  ${sourceArrow}`,
    `  Target snapshot:  ${targetArrow}`,
    '  Outcomes:',
    `    Total: ${result.outcomes.total}`,
    `    Auto matches: ${result.outcomes.autoMatches}`,
    `    Planned creates: ${result.outcomes.plannedCreates}`,
    `    Unmanaged: ${result.outcomes.unmanaged}`,
    `    Pending review: ${result.outcomes.pendingManualReview}`,
    formatBootstrapCases(result.cases),
  ].join('\n');
}

function refreshSystemRegistry(snapshot: 'source' | 'target') {
  const systemName = snapshot === 'source' ? 'hr' : 'learning';
  const app = bridgekitSystemRegistry.app;
  const selectedSystem = bridgekitSystemRegistry[systemName];
  if (app === undefined || selectedSystem === undefined) {
    throw new Error(
      `Bootstrap refresh registry is missing app or ${systemName}`,
    );
  }
  return {
    app,
    [systemName]: selectedSystem,
  };
}

export async function runBootstrapCli(
  argv: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
  io: BootstrapCliIo,
): Promise<number> {
  let command: string | undefined;
  let bootstrapRunId: string | undefined;
  let refreshSource: boolean;
  let refreshTarget: boolean;
  try {
    const parsed = parseArgs({
      args: [...argv],
      options: {
        'bootstrap-run-id': { type: 'string' },
        source: { type: 'boolean' },
        target: { type: 'boolean' },
      },
      allowPositionals: true,
    });
    command = parsed.positionals[0];
    bootstrapRunId = parsed.values['bootstrap-run-id'];
    refreshSource = parsed.values.source === true;
    refreshTarget = parsed.values.target === true;
  } catch (error) {
    io.error(errorMessage(error));
    io.error(USAGE);
    return 1;
  }
  if (command !== 'status' &&
      command !== 'cases' &&
      command !== 'refresh') {
    io.error(command === undefined
      ? 'A command is required'
      : `Unknown command: ${command}`);
    io.error(USAGE);
    return 1;
  }
  if (command === 'refresh' && refreshSource === refreshTarget) {
    io.error('bootstrap refresh requires exactly one of --source or --target');
    io.error(USAGE);
    return 1;
  }

  try {
    const appDatabaseOptions = resolveAppDatabaseOptions(environment);
    if (command === 'refresh') {
      const snapshot = refreshSource ? 'source' : 'target';
      const persistence = openSyncBootstrapOperatorPersistence(
        appDatabaseOptions,
        getPersonEmployeeRegistry(),
        personEmployeeEntityPersistence,
      );
      try {
        const connections = validateSystemConfigs(
          environment,
          refreshSystemRegistry(snapshot),
        );
        const service = new SyncBootstrapOperatorService(
          persistence.inspection,
          createSyncBootstrapRefreshProcess(
            persistence.refresh,
            connections,
          ),
        );
        const options = bootstrapRunId === undefined
          ? {}
          : { bootstrapRunId };
        io.out(formatBootstrapRefresh(await service.refresh(
          PROCESS_NAME,
          snapshot,
          options,
        )));
        return 0;
      } finally {
        persistence.close();
      }
    }
    const persistence = openReadOnlySyncBootstrapInspection(
      appDatabaseOptions,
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
  void runBootstrapCli(process.argv.slice(2), process.env, {
    out: (text) => process.stdout.write(`${text}\n`),
    error: (text) => process.stderr.write(`${text}\n`),
  }).then((exitCode) => {
    process.exitCode = exitCode;
  });
}
