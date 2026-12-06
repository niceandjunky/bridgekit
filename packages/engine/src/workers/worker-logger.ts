// SPDX-License-Identifier: Apache-2.0

export function logWorkerInfo(
  message: string,
  enabled: boolean,
  log: (message: string) => void = (entry) => console.log(entry),
): void {
  if (enabled) {
    log(message);
  }
}
