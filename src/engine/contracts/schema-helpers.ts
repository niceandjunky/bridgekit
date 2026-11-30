// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

export function functionSchema<T extends (...args: never[]) => unknown>(
  message: string,
): z.ZodCustom<T, T> {
  return z.custom<T>((value) => typeof value === 'function', message);
}
