// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

const learningEmployeePageSchema = z.object({
  employees: z.array(z.record(z.string(), z.unknown())).optional(),
  data: z.array(z.record(z.string(), z.unknown())).optional(),
  nextPage: z.union([z.string(), z.number()]).nullable().optional(),
});

export interface LearningEmployeeSource {
  listEmployees():
    | readonly Record<string, unknown>[]
    | Promise<readonly Record<string, unknown>[]>;
}

export interface HttpLearningEmployeeSourceOptions {
  baseUrl: string;
  token?: string;
  fetch?: typeof globalThis.fetch;
  employeesPath?: string;
}

export class HttpLearningEmployeeSource implements LearningEmployeeSource {
  private readonly baseUrl: string;
  private readonly fetch: typeof globalThis.fetch;
  private readonly employeesPath: string;

  public constructor(
    private readonly options: HttpLearningEmployeeSourceOptions,
  ) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetch = options.fetch ?? globalThis.fetch;
    this.employeesPath = options.employeesPath ?? '/employees';
  }

  public async listEmployees(): Promise<readonly Record<string, unknown>[]> {
    const records: Record<string, unknown>[] = [];
    const visitedPages = new Set<string>();
    let page = '1';

    while (true) {
      if (visitedPages.has(page)) {
        throw new Error('Learning Employee snapshot pagination loop');
      }
      visitedPages.add(page);

      const response = await this.fetch(this.pageUrl(page), {
        headers: this.options.token
          ? { Authorization: `Bearer ${this.options.token}` }
          : {},
      });
      if (!response.ok) {
        throw new Error(
          `Learning Employee snapshot request failed with HTTP ${response.status}`,
        );
      }

      const parsed = learningEmployeePageSchema.safeParse(
        await response.json(),
      );
      if (!parsed.success) {
        throw new Error('Learning Employee snapshot page is invalid');
      }
      const pageRecords = parsed.data.employees ?? parsed.data.data;
      if (pageRecords === undefined) {
        throw new Error('Learning Employee snapshot page is missing records');
      }
      records.push(...pageRecords);

      if (parsed.data.nextPage === undefined ||
          parsed.data.nextPage === null) {
        return records;
      }
      const nextPage = String(parsed.data.nextPage);
      if (nextPage === page) {
        throw new Error('Learning Employee snapshot pagination loop');
      }
      page = nextPage;
    }
  }

  private pageUrl(page: string): string {
    const path = this.employeesPath.startsWith('/')
      ? this.employeesPath
      : `/${this.employeesPath}`;
    const url = new URL(`${this.baseUrl}${path}`);
    url.searchParams.set('page', page);
    return url.toString();
  }
}

export {
  HttpLearningEmployeeSource as CornerstoneLearningEmployeeSource,
};
