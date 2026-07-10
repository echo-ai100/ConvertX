export const FAILURE_STATUSES = ["Failed, check logs", "File type not supported"];

const failureSet = new Set(FAILURE_STATUSES);

export function hasConversionFailures(statuses: string[]): boolean {
  return statuses.some((status) => failureSet.has(status));
}
