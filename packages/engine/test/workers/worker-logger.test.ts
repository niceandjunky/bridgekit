// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { logWorkerInfo } from '../../src/workers/worker-logger.js';

describe('logWorkerInfo', () => {
  it('emits worker info messages when enabled', () => {
    const log = vi.fn();

    logWorkerInfo('worker ran', true, log);

    expect(log).toHaveBeenCalledExactlyOnceWith('worker ran');
  });

  it('suppresses worker info messages when disabled', () => {
    const log = vi.fn();

    logWorkerInfo('worker ran', false, log);

    expect(log).not.toHaveBeenCalled();
  });
});
