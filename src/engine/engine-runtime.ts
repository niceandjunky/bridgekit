// SPDX-License-Identifier: Apache-2.0
import type { EngineConfiguration } from './engine-configuration.js';

export type EngineRuntimeRole = EngineConfiguration['policy']['role'];

export interface EngineRuntimeHost {
  initialize(): Promise<void>;
  startHttp(): Promise<void>;
  startWorkers(): Promise<void>;
  close(): Promise<void>;
}

export class EngineLifecycle {
  private startPromise?: Promise<void>;
  private stopPromise?: Promise<void>;
  private initialized = false;

  constructor(
    private readonly role: EngineRuntimeRole,
    private readonly host: EngineRuntimeHost,
  ) {}

  start(): Promise<void> {
    this.startPromise ??= this.startInternal();
    return this.startPromise;
  }

  stop(): Promise<void> {
    this.stopPromise ??= (async () => {
      if (this.startPromise !== undefined) {
        try {
          await this.startPromise;
        } catch {
          return;
        }
      }
      if (this.initialized) {
        await this.host.close();
      }
    })();
    return this.stopPromise;
  }

  private async startInternal(): Promise<void> {
    await this.host.initialize();
    this.initialized = true;

    try {
      if (this.role === 'workers' || this.role === 'all') {
        await this.host.startWorkers();
      }
      if (this.role === 'http' || this.role === 'all') {
        await this.host.startHttp();
      }
    } catch (error) {
      try {
        await this.host.close();
        this.initialized = false;
      } catch (closeError) {
        throw new AggregateError(
          [error, closeError],
          'Engine startup failed and cleanup also failed',
          { cause: closeError },
        );
      }
      throw error;
    }
  }
}

export class Engine extends EngineLifecycle {
  constructor(
    readonly configuration: EngineConfiguration,
    host: EngineRuntimeHost,
  ) {
    super(configuration.policy.role, host);
  }
}
