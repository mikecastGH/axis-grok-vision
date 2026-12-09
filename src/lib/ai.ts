/**
 * Every model call must set this. AI Gateway then routes only through
 * providers with a zero-data-retention agreement. A failure, including
 * no_zdr_providers_available, falls back to the plain rules. Do not retry
 * without this flag.
 *
 * Set AI_DISABLED=1 to skip the gateway entirely.
 */
export const zdrProviderOptions = {
  gateway: { zeroDataRetention: true },
} as const;

/** A short, safe description of a model failure for logs. Never includes request bodies. */
export function describeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`.slice(0, 240);
  return "unknown error";
}

export const ZDR_NEEDS_CREDIT_MESSAGE =
  "Private (zero-data-retention) AI needs paid AI Gateway credit on your Vercel account. Add credit and this starts working. Nothing is sent without it.";

/** The gateway refuses ZDR requests on a Hobby account with no credit. We never retry without ZDR. */
export function isZdrBlocked(error: unknown): boolean {
  const text = error instanceof Error ? error.message : "";
  return /zero data retention|zdr/i.test(text) && /paid account|no_zdr_providers_available/i.test(text);
}
