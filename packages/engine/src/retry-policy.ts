// SPDX-License-Identifier: Apache-2.0
export const MAX_RETRY_DELAY_MS = 24 * 60 * 60 * 1000;
const INITIAL_RETRY_DELAY_MS = 1000;

export interface RetryScheduleHint {
  readonly retryHintMs?: number;
  readonly nextAttemptAt?: string;
  readonly delaySource?: 'server' | 'vendor' | 'fallback';
}

export interface RetrySchedule {
  readonly delayMs: number;
  readonly delaySource: 'server' | 'vendor' | 'fallback';
  readonly nextAttemptAt: string;
}

export function calculateRetrySchedule(input: {
  readonly hint: RetryScheduleHint;
  readonly attempt: number;
  readonly now?: Date;
  readonly random?: () => number;
}): RetrySchedule {
  const now = input.now ?? new Date();
  const authoritativeDelay = readAuthoritativeDelay(input.hint, now);
  const delaySource = authoritativeDelay === undefined
    ? 'fallback'
    : input.hint.delaySource ?? 'server';
  const jitter = clampUnitRandom(input.random?.() ?? Math.random());
  const fallbackBase = Math.min(
    INITIAL_RETRY_DELAY_MS * 2 ** Math.max(0, input.attempt - 1),
    MAX_RETRY_DELAY_MS,
  );
  const fallbackDelay = Math.round(
    fallbackBase * (0.8 + jitter * 0.4),
  );
  const delayMs = Math.min(
    authoritativeDelay ?? fallbackDelay,
    MAX_RETRY_DELAY_MS,
  );
  return {
    delayMs,
    delaySource,
    nextAttemptAt: new Date(
      now.getTime() + delayMs,
    ).toISOString(),
  };
}

function readAuthoritativeDelay(
  hint: RetryScheduleHint,
  now: Date,
): number | undefined {
  if (hint.nextAttemptAt !== undefined) {
    const timestamp = Date.parse(hint.nextAttemptAt);
    if (!Number.isNaN(timestamp)) {
      return Math.max(0, timestamp - now.getTime());
    }
  }
  return hint.retryHintMs !== undefined
    && Number.isFinite(hint.retryHintMs)
    && hint.retryHintMs >= 0
    ? hint.retryHintMs
    : undefined;
}

function clampUnitRandom(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(1, Math.max(0, value));
}
