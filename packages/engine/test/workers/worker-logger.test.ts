// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logWorkerInfo } from '../../src/workers/worker-logger.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('logWorkerInfo', () => {
  it('emits worker info messages outside production', () => {
    vi.stubEnv('NODE_ENV', 'test');
    const log = vi.fn();

    logWorkerInfo('worker ran', log);

    expect(log).toHaveBeenCalledExactlyOnceWith('worker ran');
  });

  it('suppresses worker info messages in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const log = vi.fn();

    logWorkerInfo('worker ran', log);

    expect(log).not.toHaveBeenCalled();
  });
});
