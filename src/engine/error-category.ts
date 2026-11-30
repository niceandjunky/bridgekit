// SPDX-License-Identifier: Apache-2.0
export function errorCategory(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const candidate = error as {
      category?: unknown;
      reason?: unknown;
      code?: unknown;
      name?: unknown;
    };
    for (const value of [
      candidate.category,
      candidate.reason,
      candidate.code,
    ]) {
      if (
        typeof value === 'string'
        && /^[A-Z][A-Z0-9_]*$/.test(value)
      ) {
        return value;
      }
    }
    if (candidate.name === 'ZodError') return 'VALIDATION_ERROR';
    if (
      typeof candidate.name === 'string'
      && candidate.name !== 'Error'
      && /^[A-Za-z][A-Za-z0-9]*Error$/.test(candidate.name)
    ) {
      return candidate.name;
    }
  }
  return 'UNEXPECTED_ERROR';
}
