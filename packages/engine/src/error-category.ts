// SPDX-License-Identifier: Apache-2.0
export function errorCategory(error: unknown): string {
  const allowed = new Set([
    'APP_CLIENT',
    'CONSTRAINT_VIOLATION',
    'CONTRACT',
    'DATABASE_UNAVAILABLE',
    'DELIVERY',
    'INTERNAL',
    'INVALID_INPUT',
    'MAPPING_NOT_FOUND',
    'TRANSFORMATION',
    'VALIDATION_ERROR',
  ]);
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
        && allowed.has(value)
      ) {
        return value;
      }
    }
    if (candidate.name === 'ZodError') return 'VALIDATION_ERROR';
  }
  return 'UNEXPECTED_ERROR';
}
