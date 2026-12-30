import { distanceBetween } from '#lib/utils/distance.ts';

export const PREDICT_POINT_COVERAGE_METERS = 500;

export type PredictPointSegment = {
  end: 'departure' | 'arrival';
  from: [number, number];
  to: [number, number];
};

const lonLat = (
  coordinate: readonly [number, number, ...number[]],
): [number, number] => [coordinate[0], coordinate[1]];

export const buildPredictPointSegments = ({
  from,
  to,
  samples,
}: {
  from: { lon: number; lat: number } | null;
  to: { lon: number; lat: number } | null;
  samples: { coordinate: readonly [number, number, ...number[]] }[];
}): PredictPointSegment[] => {
  // Each end is independent. A missing airport skips only that connector.
  if (samples.length < 2) return [];

  const first = samples[0]!.coordinate;
  const last = samples.at(-1)!.coordinate;
  const segments: PredictPointSegment[] = [];

  if (
    from &&
    distanceBetween([from.lon, from.lat], lonLat(first)) >
      PREDICT_POINT_COVERAGE_METERS
  ) {
    segments.push({
      end: 'departure',
      from: [from.lon, from.lat],
      to: lonLat(first),
    });
  }

  if (
    to &&
    distanceBetween(lonLat(last), [to.lon, to.lat]) >
      PREDICT_POINT_COVERAGE_METERS
  ) {
    segments.push({
      end: 'arrival',
      from: lonLat(last),
      to: [to.lon, to.lat],
    });
  }

  return segments;
};

// Dash units are line widths. Scale like the estimated dash, but keep a
// shorter pattern so width 2 is not the estimated [10, 23].
export const getPredictPointDashArray = (width: number): [number, number] => {
  const halfWidth = Math.max(1, width) / 2;
  return [3 / halfWidth, 5 / halfWidth];
};
