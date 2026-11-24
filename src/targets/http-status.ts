export function isSuccessHttpStatus(httpStatus: number): boolean {
  return httpStatus >= 200 && httpStatus < 300;
}
