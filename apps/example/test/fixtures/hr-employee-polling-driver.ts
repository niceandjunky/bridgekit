// SPDX-License-Identifier: Apache-2.0
import type {
  PollingDriver,
  PollingDriverPage,
} from '../../src/systems/hr/sync/polling-driver.js';

interface HrEmployeeSourceFixture {
  listEmployees():
    | readonly Record<string, unknown>[]
    | Promise<readonly Record<string, unknown>[]>;
}

export function createHrEmployeePollingDriverFixture(
  source: HrEmployeeSourceFixture,
): PollingDriver {
  return {
    pollPage: async (): Promise<PollingDriverPage> => ({
      records: await source.listEmployees(),
    }),
  };
}
