// SPDX-License-Identifier: Apache-2.0
export function isSuccessHttpStatus(httpStatus: number): boolean {
  return httpStatus >= 200 && httpStatus < 300;
}

export function classifyHttpStatus(
  httpStatus: number,
): 'success' | 'retryable_failure' | 'terminal_failure' {
  if (isSuccessHttpStatus(httpStatus)) {
    return 'success';
  }
  return httpStatus === 408
    || httpStatus === 429
    || (httpStatus >= 500 && httpStatus <= 599)
    ? 'retryable_failure'
    : 'terminal_failure';
}
