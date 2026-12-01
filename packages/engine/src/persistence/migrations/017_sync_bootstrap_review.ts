// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export function migrateSyncBootstrapReview(db: Database.Database): void {
  db.transaction(() => {
    const outcomeColumns = db.pragma(
      'table_info(sync_bootstrap_outcomes)',
    ) as Array<{ name: string }>;
    if (!outcomeColumns.some(({ name }) => name === 'evidence')) {
      db.exec(`
        ALTER TABLE sync_bootstrap_outcomes
        ADD COLUMN evidence JSON NOT NULL DEFAULT '{}'
      `);
    }
    if (!outcomeColumns.some(({ name }) => name === 'proposal')) {
      db.exec(`
        ALTER TABLE sync_bootstrap_outcomes
        ADD COLUMN proposal JSON NOT NULL DEFAULT '{}'
      `);
    }

    const reviewColumns = db.pragma(
      'table_info(sync_bootstrap_review_cases)',
    ) as Array<{ name: string }>;
    const addReviewColumn = (name: string, definition: string): void => {
      if (!reviewColumns.some((column) => column.name === name)) {
        db.exec(`
          ALTER TABLE sync_bootstrap_review_cases
          ADD COLUMN ${name} ${definition}
        `);
      }
    };
    addReviewColumn('evidence', "JSON NOT NULL DEFAULT '{}'");
    addReviewColumn('proposal', "JSON NOT NULL DEFAULT '{}'");
    addReviewColumn('outcome', 'TEXT');
    addReviewColumn('required_for_activation', 'INTEGER NOT NULL DEFAULT 1');
    addReviewColumn('snapshot_status', "TEXT NOT NULL DEFAULT 'CURRENT'");
    addReviewColumn('decision', 'TEXT');
    addReviewColumn('decision_reason', 'TEXT');
    addReviewColumn('reviewer', 'TEXT');
    addReviewColumn('decided_at', 'TIMESTAMP');
    addReviewColumn(
      'approved_source_polling_run_id',
      'TEXT',
    );
    addReviewColumn(
      'approved_target_polling_run_id',
      'TEXT',
    );
    addReviewColumn('approval_valid', 'INTEGER NOT NULL DEFAULT 0');
    addReviewColumn('updated_at', 'TIMESTAMP');

    const bootstrapColumns = db.pragma(
      'table_info(sync_bootstrap_runs)',
    ) as Array<{ name: string }>;
    const addBootstrapColumn = (name: string, definition: string): void => {
      if (!bootstrapColumns.some((column) => column.name === name)) {
        db.exec(`
          ALTER TABLE sync_bootstrap_runs
          ADD COLUMN ${name} ${definition}
        `);
      }
    };
    addBootstrapColumn('activated_by', 'TEXT');
    addBootstrapColumn('activation_reason', 'TEXT');
    addBootstrapColumn('activated_source_polling_run_id', 'TEXT');
    addBootstrapColumn('activated_target_polling_run_id', 'TEXT');
    addBootstrapColumn('maximum_snapshot_age_ms', 'INTEGER');
    addBootstrapColumn('activated_at', 'TIMESTAMP');
  })();
}
