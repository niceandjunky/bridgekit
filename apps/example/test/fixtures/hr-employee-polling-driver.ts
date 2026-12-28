// SPDX-License-Identifier: Apache-2.0
import type {
  PollingDriver,
  PollingPage,
} from '@niceandjunky/bridgekit-engine';

interface HrEmployeeSourceFixture {
  listEmployees():
    | readonly Record<string, unknown>[]
    | Promise<readonly Record<string, unknown>[]>;
}

export function createHrEmployeePollingDriverFixture(
  source: HrEmployeeSourceFixture,
): PollingDriver<Record<string, unknown>> {
  return {
    pollPage: async (): Promise<PollingPage<Record<string, unknown>>> => ({
      records: await source.listEmployees(),
    }),
  };
}
