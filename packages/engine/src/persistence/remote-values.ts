// SPDX-License-Identifier: Apache-2.0

export function normalizeRemoteTimestamp(value: string | Date): string {
  if (value instanceof Date) return value.toISOString();
  const mysqlUtc = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d+))?$/u
    .exec(value);
  if (mysqlUtc === null) return value;
  const fraction = (mysqlUtc[3] ?? '').padEnd(3, '0').slice(0, 3);
  return `${mysqlUtc[1]}T${mysqlUtc[2]}.${fraction}Z`;
}
