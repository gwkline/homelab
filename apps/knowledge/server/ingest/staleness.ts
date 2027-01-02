/**
 * Freshness budgets for registered sources. GitHub sources are expected to
 * sync on the ingest scheduler's half-hour cadence, so an hour without a
 * successful job is already behind. File and URL sources depend on an
 * external publisher, so they get a two-day budget before they count as stale.
 */

export const GITHUB_STALE_AFTER_MS = 60 * 60 * 1000;
export const PUBLISH_STALE_AFTER_MS = 48 * 60 * 60 * 1000;

export const staleAfterMs = (kind: string): number =>
  kind === "github" ? GITHUB_STALE_AFTER_MS : PUBLISH_STALE_AFTER_MS;

export const sourceIsStale = (
  source: { readonly kind: string; readonly lastSyncAt: string | null },
  now: number = Date.now()
): boolean => {
  if (source.lastSyncAt === null) {
    return true;
  }
  const finished = Date.parse(source.lastSyncAt);
  if (!Number.isFinite(finished)) {
    return true;
  }
  return now - finished > staleAfterMs(source.kind);
};
