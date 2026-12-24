/** TRD §6: 2 automatic retries with exponential backoff, then `failed`. */
export const MAX_AUTOMATIC_RETRIES = 2;
export const RETRY_BASE_DELAY_MS = 30_000;

export type RetryDecision = { retry: true; delayMs: number } | { retry: false };

/**
 * `failures` counts the failed attempts so far, including the one just
 * reported (1 after the first failure). Usage-limit failures never come here:
 * they pause the step instead (TRD §6). A `lasting` failure has a cause that
 * trying again cannot fix.
 */
export function retryDecision(
  failures: number,
  lasting = false,
): RetryDecision {
  if (!Number.isInteger(failures) || failures < 1)
    throw new RangeError("failures must be an integer ≥ 1");
  if (lasting || failures > MAX_AUTOMATIC_RETRIES) return { retry: false };
  return { retry: true, delayMs: RETRY_BASE_DELAY_MS * 2 ** (failures - 1) };
}
