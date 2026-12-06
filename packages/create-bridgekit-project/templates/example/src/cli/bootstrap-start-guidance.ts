// SPDX-License-Identifier: Apache-2.0

export function formatBootstrapStartCommand(
  processName: string,
  bootstrapRunId: string,
): string {
  return 'sync bootstrap start ' +
    `--process ${processName} ` +
    `--bootstrap-run-id ${bootstrapRunId}`;
}

export function formatBootstrapStatusCommand(
  processName: string,
  bootstrapRunId: string,
): string {
  return 'sync bootstrap status ' +
    `--process ${processName} ` +
    `--bootstrap-run-id ${bootstrapRunId}`;
}
