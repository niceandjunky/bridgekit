// SPDX-License-Identifier: Apache-2.0
export function errorCategory(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
