// SPDX-License-Identifier: Apache-2.0

export function logWorkerInfo(
  message: string,
  log: (message: string) => void = (entry) => console.log(entry),
): void {
  if (process.env.NODE_ENV !== 'production') {
    log(message);
  }
}
