// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

const PROCESS_NAME = 'hr-employees-learning';

/**
 * Minimal read surface shared by the engine `DatabaseConnection` and a raw
 * `better-sqlite3` handle. The inspection services below form the service
 * boundary a future frontend can reuse.
 */
export interface BootstrapInspectionStatement {
  get(...parameters: unknown[]): unknown;
  all(...parameters: unknown[]): unknown[];
}

export interface BootstrapInspectionDatabase {
  prepare(sql: string): BootstrapInspectionStatement;
}

/** Operator-facing failure with an actionable message. */
export class BootstrapInspectionError extends Error {}

export interface BootstrapInspectionOptions {
  bootstrapRunId?: string;
}

export interface BootstrapStatus {
  bootstrapRunId: string;
  processName: string;
  phase:
    | 'BOOTSTRAPPING'
    | 'AWAITING_REVIEW'
    | 'AWAITING_ACTIVATION'
    | 'SUCCESS'
    | 'FAILED';
  syncRunId: string;
  startedAt: string;
  completedAt: string | undefined;
  errorMessage: string | undefined;
  sourceSystemId: string;
  targetSystemId: string;
  sourceSnapshotId: string | undefined;
  targetSnapshotId: string | undefined;
  reviewCounts: {
    current: number;
    open: number;
    resolved: number;
  };
  schedule: {
    registered: boolean;
    enabled: boolean | undefined;
    nextDueAt: string | undefined;
    wasEnabledBeforeBootstrap: boolean | undefined;
  };
}

export interface BootstrapReviewCaseView {
  caseId: string;
  bootstrapRunId: string;
  systemId: string;
  externalId: string;
  reason: string;
  outcome: string | undefined;
  state: 'OPEN' | 'RESOLVED';
  candidateRecordIds: string[];
  snapshotStatus: string;
  proposalKind: string;
}

const optionalText = z.string().nullish()
  .transform((value) => value ?? undefined);
const optionalFlag = z.union([z.literal(0), z.literal(1)]).nullish()
  .transform((value) => value === null || value === undefined
    ? undefined
    : value === 1);

const bootstrapRunRowSchema = z.object({
  id: z.string().min(1),
  process_name: z.string().min(1),
  status: z.enum([
    'BOOTSTRAPPING',
    'AWAITING_REVIEW',
    'AWAITING_ACTIVATION',
    'SUCCESS',
    'FAILED',
  ]),
  sync_run_id: z.string().min(1),
  started_at: z.string().min(1),
  completed_at: optionalText,
  error_message: optionalText,
  source_system_id: z.string().min(1),
  target_system_id: z.string().min(1),
  source_polling_run_id: optionalText,
  target_polling_run_id: optionalText,
  schedule_was_enabled: optionalFlag,
});

type BootstrapRunRow = z.infer<typeof bootstrapRunRowSchema>;

const reviewCountsRowSchema = z.object({
  current: z.number().int().min(0),
  open: z.number().int().min(0),
  resolved: z.number().int().min(0),
});

const scheduleRowSchema = z.object({
  enabled: z.union([z.literal(0), z.literal(1)]),
  next_due_at: z.string().min(1),
});

const jsonText = (description: string) => z.string()
  .transform((value, ctx) => {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      ctx.addIssue({ code: 'custom', message: `${description} is not valid JSON` });
      return z.NEVER;
    }
  });

const reviewCaseRowSchema = z.object({
  id: z.string().min(1),
  bootstrap_run_id: z.string().min(1),
  system_id: z.string().min(1),
  external_id: z.string().min(1),
  reason: z.string().min(1),
  outcome: optionalText,
  state: z.enum(['OPEN', 'RESOLVED']),
  candidate_ids: jsonText('candidate_ids')
    .pipe(z.array(z.string())),
  snapshot_status: z.string().min(1),
  proposal: jsonText('proposal')
    .pipe(z.object({ kind: z.string().min(1) }).loose()),
});

const RUN_COLUMNS = `
  id, process_name, status, sync_run_id, started_at, completed_at,
  error_message, source_system_id, target_system_id,
  source_polling_run_id, target_polling_run_id, schedule_was_enabled
`;

function parseBootstrapRunRow(row: unknown): BootstrapRunRow {
  const parsed = bootstrapRunRowSchema.safeParse(row);
  if (!parsed.success) {
    throw new BootstrapInspectionError(
      'Bootstrap run data in the APP Database is malformed: ' +
        parsed.error.issues
          .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
          .join('; '),
    );
  }
  return parsed.data;
}

function selectBootstrapRun(
  database: BootstrapInspectionDatabase,
  bootstrapRunId: string | undefined,
): BootstrapRunRow {
  if (bootstrapRunId !== undefined) {
    const row = database.prepare(`
      SELECT ${RUN_COLUMNS}
      FROM sync_bootstrap_runs
      WHERE id = ?
    `).get(bootstrapRunId);
    if (row === undefined) {
      throw new BootstrapInspectionError(
        `Bootstrap run ${bootstrapRunId} was not found; ` +
          'run "bootstrap status" without --bootstrap-run-id to inspect ' +
          'the latest run',
      );
    }
    return parseBootstrapRunRow(row);
  }

  const row = database.prepare(`
    SELECT ${RUN_COLUMNS}
    FROM sync_bootstrap_runs
    WHERE process_name = ?
    ORDER BY started_at DESC, rowid DESC
    LIMIT 1
  `).get(PROCESS_NAME);
  if (row === undefined) {
    throw new BootstrapInspectionError(
      `No ${PROCESS_NAME} Bootstrap run exists yet; ` +
        'start the engine so the Sync Bootstrap can record one',
    );
  }
  return parseBootstrapRunRow(row);
}

export function getBootstrapStatus(
  database: BootstrapInspectionDatabase,
  options: BootstrapInspectionOptions = {},
): BootstrapStatus {
  const run = selectBootstrapRun(database, options.bootstrapRunId);

  const countsRow = database.prepare(`
    SELECT
      COUNT(*) AS current,
      COALESCE(SUM(CASE WHEN state = 'OPEN' THEN 1 ELSE 0 END), 0) AS open,
      COALESCE(SUM(CASE WHEN state = 'RESOLVED' THEN 1 ELSE 0 END), 0)
        AS resolved
    FROM sync_bootstrap_review_cases
    WHERE bootstrap_run_id = ? AND required_for_activation = 1
  `).get(run.id);
  const counts = reviewCountsRowSchema.parse(countsRow);

  const scheduleRow = database.prepare(`
    SELECT enabled, next_due_at
    FROM sync_schedules
    WHERE process_name = ?
  `).get(run.process_name);
  const schedule = scheduleRow === undefined
    ? undefined
    : scheduleRowSchema.parse(scheduleRow);

  return {
    bootstrapRunId: run.id,
    processName: run.process_name,
    phase: run.status,
    syncRunId: run.sync_run_id,
    startedAt: run.started_at,
    completedAt: run.completed_at,
    errorMessage: run.error_message,
    sourceSystemId: run.source_system_id,
    targetSystemId: run.target_system_id,
    sourceSnapshotId: run.source_polling_run_id,
    targetSnapshotId: run.target_polling_run_id,
    reviewCounts: {
      current: counts.current,
      open: counts.open,
      resolved: counts.resolved,
    },
    schedule: {
      registered: schedule !== undefined,
      enabled: schedule === undefined ? undefined : schedule.enabled === 1,
      nextDueAt: schedule?.next_due_at,
      wasEnabledBeforeBootstrap: run.schedule_was_enabled,
    },
  };
}

export function listBootstrapReviewCases(
  database: BootstrapInspectionDatabase,
  options: BootstrapInspectionOptions = {},
): BootstrapReviewCaseView[] {
  const run = selectBootstrapRun(database, options.bootstrapRunId);

  const rows = database.prepare(`
    SELECT id, bootstrap_run_id, system_id, external_id, reason,
           outcome, state, candidate_ids, snapshot_status, proposal
    FROM sync_bootstrap_review_cases
    WHERE bootstrap_run_id = ? AND required_for_activation = 1
    ORDER BY created_at ASC, rowid ASC
  `).all(run.id);

  return rows.map((row) => {
    const caseId = typeof row === 'object' && row !== null && 'id' in row
      ? String((row as { id: unknown }).id)
      : '(unknown)';
    const parsed = reviewCaseRowSchema.safeParse(row);
    if (!parsed.success) {
      throw new BootstrapInspectionError(
        `Review case ${caseId} in the APP Database is malformed: ` +
          parsed.error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; '),
      );
    }
    return {
      caseId: parsed.data.id,
      bootstrapRunId: parsed.data.bootstrap_run_id,
      systemId: parsed.data.system_id,
      externalId: parsed.data.external_id,
      reason: parsed.data.reason,
      outcome: parsed.data.outcome,
      state: parsed.data.state,
      candidateRecordIds: parsed.data.candidate_ids,
      snapshotStatus: parsed.data.snapshot_status,
      proposalKind: parsed.data.proposal.kind,
    };
  });
}
