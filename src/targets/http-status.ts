// SPDX-License-Identifier: Apache-2.0
export function isSuccessHttpStatus(httpStatus: number): boolean {
  return httpStatus >= 200 && httpStatus < 300;
}
