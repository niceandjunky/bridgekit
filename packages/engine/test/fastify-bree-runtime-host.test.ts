// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import Bree from 'bree';
import {
  FastifyBreeRuntimeHost,
} from '../src/fastify-bree-runtime-host.js';

const scheduler = vi.hoisted(() => ({
  start: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  stop: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
}));

vi.mock('bree', () => ({
  default: vi.fn(function BreeMock() {
    return scheduler;
  }),
}));

describe('FastifyBreeRuntimeHost', () => {
  it('translates generic routes into Fastify requests and responses', async () => {
    const host = new FastifyBreeRuntimeHost({
      host: '127.0.0.1',
      port: 0,
    });
    const handler = vi.fn(async (request) => ({
      statusCode: 201,
      body: {
        params: request.params,
        signature: request.headers['x-test-signature'],
        payload: request.body,
        rawBody: request.rawBody,
      },
    }));

    await host.startHttp([{
      method: 'POST',
      path: '/items/{itemId}',
      bodyLimitBytes: 1024,
      handler,
    }]);

    try {
      const response = await fetch(`${host.httpBaseUrl()}/items/item-1`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-test-signature': 'signature-1',
        },
        body: JSON.stringify({ name: 'one' }),
      });

      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({
        params: { itemId: 'item-1' },
        signature: 'signature-1',
        payload: { name: 'one' },
        rawBody: '{"name":"one"}',
      });
      expect(handler).toHaveBeenCalledOnce();
    } finally {
      await host.stop();
    }
  });

  it('passes generic worker descriptors to Bree and stops once', async () => {
    scheduler.start.mockClear();
    scheduler.stop.mockClear();
    vi.mocked(Bree).mockClear();
    const host = new FastifyBreeRuntimeHost();
    const jobs = [{
      name: 'processing-worker',
      path: '/engine/workers/processing-worker.js',
      interval: 5000,
      worker: {
        workerData: { database: ':memory:' },
      },
    }];

    await host.startWorkers(jobs);
    await Promise.all([host.stop(), host.stop(), host.stop()]);

    expect(vi.mocked(Bree)).toHaveBeenCalledWith(
      expect.objectContaining({ jobs }),
    );
    expect(scheduler.start).toHaveBeenCalledOnce();
    expect(scheduler.stop).toHaveBeenCalledOnce();
  });

  it('reports unavailable HTTP resources explicitly', () => {
    const host = new FastifyBreeRuntimeHost();

    expect(() => host.httpBaseUrl()).toThrow(
      'HTTP resources are unavailable for this Engine role',
    );
  });
});
