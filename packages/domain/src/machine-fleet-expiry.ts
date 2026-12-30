import { DateTime } from "effect";

const epochMs = (timestamp: string) =>
  DateTime.toEpochMillis(DateTime.makeUnsafe(timestamp));

export const expired = (
  timestamp: string,
  maxAgeSeconds: number,
  nowMs: number
) => nowMs - epochMs(timestamp) > maxAgeSeconds * 1000;

// Personal coverage observed ahead of this clock is not current, as in Overview.
export const publicationExpired = (
  snapshot: { coverage?: unknown; generatedAt: string },
  maxAgeSeconds: number,
  nowMs: number
) =>
  (snapshot.coverage !== undefined && epochMs(snapshot.generatedAt) > nowMs) ||
  expired(snapshot.generatedAt, maxAgeSeconds, nowMs);
