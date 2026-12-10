// SPDX-License-Identifier: Apache-2.0
import type {
  DatabaseAdapterSession,
} from '@niceandjunky/bridgekit-engine';

export class SqliteLearningEmployeeSnapshotSource {
  public constructor(private readonly session: DatabaseAdapterSession) {}

  public async listEmployees(): Promise<readonly Record<string, unknown>[]> {
    const result = await this.session.execute('SELECT * FROM employees');
    return result.rows;
  }
}
