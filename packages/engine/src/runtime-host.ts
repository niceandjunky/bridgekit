// SPDX-License-Identifier: Apache-2.0
import type { EngineWorkerJob } from './worker-jobs.js';

export type EngineRuntimeHttpMethod = 'GET' | 'POST';

export interface EngineRuntimeRequest {
  readonly params: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: unknown;
  readonly rawBody?: string;
}

export interface EngineRuntimeResponse {
  readonly statusCode: number;
  readonly body: unknown;
}

export interface EngineRuntimeRoute {
  readonly method: EngineRuntimeHttpMethod;
  readonly path: string;
  readonly bodyLimitBytes?: number;
  readonly handler: (
    request: EngineRuntimeRequest,
  ) => Promise<EngineRuntimeResponse>;
}

export type EngineRuntimeJob = EngineWorkerJob;

export interface EngineRuntimeHost {
  startHttp(routes: readonly EngineRuntimeRoute[]): Promise<void>;
  startWorkers(jobs: readonly EngineRuntimeJob[]): Promise<void>;
  httpBaseUrl(): string;
  stop(): Promise<void>;
}
