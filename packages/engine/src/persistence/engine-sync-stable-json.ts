// SPDX-License-Identifier: Apache-2.0

export function engineSyncStableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(engineSyncStableJson).join(',')}]`;
  }
  if (typeof value !== 'object' || value === null) {
    return JSON.stringify(value) ?? 'undefined';
  }
  return `{${
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) =>
        `${JSON.stringify(key)}:${engineSyncStableJson(entry)}`)
      .join(',')
  }}`;
}
