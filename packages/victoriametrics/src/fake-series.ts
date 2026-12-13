import type { SeriesPoint } from "@homelab/domain/series";

// Sum fixture machine series at matching timestamps for cluster queries.
export const sumFixtureSeries = <Profile>(
  profiles: readonly Profile[],
  makeSeries: (
    profile: Profile,
    startSeconds: number,
    endSeconds: number,
    stepSeconds: number
  ) => readonly SeriesPoint[],
  startSeconds: number,
  endSeconds: number,
  stepSeconds: number
): readonly SeriesPoint[] => {
  const series = profiles.map((profile) =>
    makeSeries(profile, startSeconds, endSeconds, stepSeconds)
  );
  const first = series[0] ?? [];
  return first.map((point, index) => ({
    at: point.at,
    value: series.reduce((sum, points) => sum + (points[index]?.value ?? 0), 0),
  }));
};
