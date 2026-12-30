import { PathStyleExtension } from '@deck.gl/extensions';
import { describe, expect, it } from 'vitest';

import {
  buildFlightTrackPaths,
  selectDrawnRoutes,
  type FlightArc,
  type FlightTrackPath,
} from './flight-layer-data';
import {
  buildFlightTrackLayers,
  type FlightTrackRenderContext,
  prepareFlightTrackLayerData,
  type RenderableFlightTrackRun,
} from './flight-track-layers';
import {
  buildPredictPointSegments,
  getPredictPointDashArray,
  PREDICT_POINT_COVERAGE_METERS,
} from './flight-track-predict';

import {
  toFlightTrackSamples,
  type FlightTrackCoordinate,
  type FlightTrackRow,
} from '#lib/track/schema.ts';
import { distanceBetween } from '#lib/utils/distance.ts';
import type { FlightData } from '#lib/utils/index.ts';

const renderContext = (): FlightTrackRenderContext => ({
  geometry: { parameters: {}, extensions: [], wrapLongitude: false },
  appearance: {
    getWidth: () => 2,
    getStandardColor: () => [1, 2, 3],
    getAltitudeColor: () => [4, 5, 6],
    getGroundCasingColor: () => [9, 9, 11, 220],
    getEstimatedUnderlayColor: () => [24, 24, 27, 190],
    updateTriggers: { width: [], standardColor: [], altitudeColor: [] },
  },
  interaction: { onHover: undefined, onClick: undefined },
});

const airports = {
  from: { id: 1, lon: 0, lat: 0 },
  to: { id: 2, lon: 10, lat: 10 },
};

const trackedPath = (
  coordinates: FlightTrackCoordinate[],
  options: { estimated?: boolean[] } = {},
  ends: {
    from: { lon: number; lat: number };
    to: { lon: number; lat: number };
  } = airports,
) =>
  ({
    flightId: 1,
    from: { id: 1, ...ends.from },
    to: { id: 2, ...ends.to },
    samples: toFlightTrackSamples({ coordinates, ...options }),
  }) as FlightTrackPath;

describe('predict-point track connectors', () => {
  it('connects uncovered track ends without replacing the recorded track', () => {
    const samples = toFlightTrackSamples({
      coordinates: [
        [40, 40],
        [50, 50],
      ],
    });
    expect(
      buildPredictPointSegments({
        from: { lon: 0, lat: 0 },
        to: { lon: 10, lat: 10 },
        samples,
      }),
    ).toEqual([
      { end: 'departure', from: [0, 0], to: [40, 40] },
      { end: 'arrival', from: [50, 50], to: [10, 10] },
    ]);

    const data = prepareFlightTrackLayerData(
      [
        trackedPath([
          [40, 40],
          [50, 50],
        ]),
      ],
      'standard',
    );

    expect(data.predictRuns).toHaveLength(2);
    expect(data.predictRuns).toMatchObject([
      {
        predictPoint: true,
        estimated: false,
        ground: false,
        altitudeFeet: null,
      },
      {
        predictPoint: true,
        estimated: false,
        ground: false,
        altitudeFeet: null,
      },
    ]);
    expect(data.predictRuns[0]!.displayPath[0]).toEqual([0, 0]);
    expect(data.predictRuns[0]!.displayPath.at(-1)).toEqual([40, 40]);
    expect(data.predictRuns[1]!.displayPath[0]).toEqual([50, 50]);
    expect(data.predictRuns[1]!.displayPath.at(-1)).toEqual([10, 10]);
    expect(data.predictRuns[0]!.displayPath.length).toBeGreaterThan(2);
    expect(data.predictRuns[1]!.displayPath.length).toBeGreaterThan(2);
    expect(data.solidRuns).toHaveLength(1);
    expect(data.solidRuns[0]).toMatchObject({
      estimated: false,
      predictPoint: false,
    });
    expect(data.solidRuns[0]!.displayPath[0]).toEqual([40, 40]);
    expect(data.solidRuns[0]!.displayPath.at(-1)).toEqual([50, 50]);
    expect(data.solidRuns).not.toEqual(
      expect.arrayContaining(data.predictRuns),
    );
    expect(data.paths[0]!.displayPath[0]).toEqual([40, 40]);
    expect(data.paths[0]!.displayPath.at(-1)).toEqual([50, 50]);
  });

  it('adds no predict-point segment when the track already meets both airports', () => {
    const data = prepareFlightTrackLayerData(
      [
        trackedPath([
          [0, 0],
          [10, 10],
        ]),
      ],
      'standard',
    );

    expect(data.predictRuns).toEqual([]);
    expect(data.solidRuns).toHaveLength(1);
    expect(data.solidRuns[0]!.displayPath[0]).toEqual([0, 0]);
    expect(data.solidRuns[0]!.displayPath.at(-1)).toEqual([10, 10]);
  });

  it('keeps an end inside the coverage radius free of a predict segment', () => {
    let low = 0;
    let high = 1;
    for (let step = 0; step < 60; step++) {
      const mid = (low + high) / 2;
      if (distanceBetween([0, 0], [0, mid]) > PREDICT_POINT_COVERAGE_METERS) {
        high = mid;
      } else {
        low = mid;
      }
    }

    const covered = buildPredictPointSegments({
      from: { lon: 0, lat: 0 },
      to: { lon: 0, lat: low },
      samples: [{ coordinate: [0, low] }, { coordinate: [0, low] }],
    });
    const uncovered = buildPredictPointSegments({
      from: { lon: 0, lat: 0 },
      to: { lon: 0, lat: low },
      samples: [{ coordinate: [0, high] }, { coordinate: [0, low] }],
    });

    expect(distanceBetween([0, 0], [0, low])).toBeLessThanOrEqual(
      PREDICT_POINT_COVERAGE_METERS,
    );
    expect(distanceBetween([0, 0], [0, high])).toBeGreaterThan(
      PREDICT_POINT_COVERAGE_METERS,
    );
    expect(covered).toEqual([]);
    expect(uncovered).toEqual([
      { end: 'departure', from: [0, 0], to: [0, high] },
    ]);
  });

  it('keeps the route arc when a flight has no track and draws no predict points', () => {
    const from = { id: 1, lat: 0, lon: 0 };
    const to = { id: 2, lat: 10, lon: 10 };
    const flights = [{ id: 7, from, to }] as FlightData[];
    const arcs = [{ from, to, flights: [{ id: 7 }] }] as FlightArc[];

    const drawn = selectDrawnRoutes(flights, arcs, [], () => true);

    expect(drawn.arcs).toEqual(arcs);
    expect(drawn.tracks).toEqual([]);
    expect(buildFlightTrackPaths(flights, arcs, [])).toEqual([]);
    expect(
      prepareFlightTrackLayerData(
        buildFlightTrackPaths(flights, arcs, []),
        'standard',
      ).predictRuns,
    ).toEqual([]);
  });

  it('omits the airport great-circle when every flight on the route is tracked', () => {
    const from = { id: 1, lat: 0, lon: 0 };
    const to = { id: 2, lat: 10, lon: 10 };
    const flights = [{ id: 7, from, to }] as FlightData[];
    const arcs = [{ from, to, flights: [{ id: 7 }] }] as FlightArc[];
    const tracks = [
      {
        flightId: 7,
        coordinates: [
          [40, 40],
          [50, 50],
        ],
      },
    ] as FlightTrackRow[];

    const drawn = selectDrawnRoutes(flights, arcs, tracks, () => true);
    const paths = buildFlightTrackPaths(flights, arcs, tracks);
    const data = prepareFlightTrackLayerData(paths, 'standard');

    expect(drawn.arcs).toEqual([]);
    expect(paths).toHaveLength(1);
    expect(data.solidRuns).toHaveLength(1);
    expect(data.solidRuns[0]!.displayPath[0]).toEqual([40, 40]);
    expect(data.solidRuns[0]!.displayPath.at(-1)).toEqual([50, 50]);
    expect(data.paths[0]!.displayPath[0]).toEqual([40, 40]);
    expect(data.paths[0]!.displayPath.at(-1)).toEqual([50, 50]);
    expect(
      data.predictRuns.some(
        (run) =>
          run.displayPath[0]?.[0] === 0 &&
          run.displayPath[0]?.[1] === 0 &&
          run.displayPath.at(-1)?.[0] === 10 &&
          run.displayPath.at(-1)?.[1] === 10,
      ),
    ).toBe(false);
  });

  it('keeps an in-track estimated edge estimated beside predict segments', () => {
    const data = prepareFlightTrackLayerData(
      [
        trackedPath(
          [
            [40, 40, 1_000],
            [45, 45, 2_000],
            [50, 50, 3_000],
          ],
          { estimated: [false, true, false] },
        ),
      ],
      'standard',
    );

    expect(data.estimatedRuns).toHaveLength(1);
    expect(data.estimatedRuns[0]).toMatchObject({
      estimated: true,
      predictPoint: false,
    });
    expect(data.estimatedRuns[0]!.displayPath[0]).toEqual([40, 40]);
    expect(data.estimatedRuns[0]!.displayPath.at(-1)).toEqual([45, 45]);
    expect(data.predictRuns).toHaveLength(2);
    expect(
      data.predictRuns.every(
        (run) => run.predictPoint === true && run.estimated === false,
      ),
    ).toBe(true);
    expect(data.solidRuns.some((run) => run.predictPoint === true)).toBe(false);
  });

  it('draws a non-solid predict layer and does not store predict points', () => {
    const coordinates = [
      [40, 40, 100],
      [50, 50, 200],
    ] as FlightTrackCoordinate[];
    const path = trackedPath(coordinates);
    const coordinateRefs = path.samples.map((sample) => sample.coordinate);

    const data = prepareFlightTrackLayerData([path], 'standard');

    expect(path.samples).toHaveLength(2);
    expect(path.samples[0]!.coordinate).toBe(coordinateRefs[0]);
    expect(path.samples[1]!.coordinate).toBe(coordinateRefs[1]);
    expect(coordinates).toEqual([
      [40, 40, 100],
      [50, 50, 200],
    ]);

    for (const style of ['standard', 'altitude'] as const) {
      const layers = buildFlightTrackLayers({
        data:
          style === 'standard'
            ? data
            : prepareFlightTrackLayerData([path], style),
        style,
        context: renderContext(),
      });
      const predictLayer = layers.find(
        (layer) => layer.id === 'predict-track-path-layer',
      );
      expect(predictLayer).toBeDefined();
      const props = predictLayer!.props as unknown as {
        data: RenderableFlightTrackRun[];
        extensions?: unknown[];
        getDashArray: (run: RenderableFlightTrackRun) => [number, number];
      };
      expect(props.data.length).toBeGreaterThan(0);
      expect(
        props.extensions?.some(
          (extension) => extension instanceof PathStyleExtension,
        ),
      ).toBe(true);
      const dashArray = props.getDashArray(props.data[0]!);
      expect(dashArray).toEqual(getPredictPointDashArray(2));
      expect(dashArray[0]).toBeGreaterThan(0);
      expect(dashArray[1]).toBeGreaterThan(0);
      expect(dashArray).not.toEqual([10, 23]);
    }

    expect(path.samples[0]!.coordinate).toBe(coordinateRefs[0]);
    expect(path.samples[1]!.coordinate).toBe(coordinateRefs[1]);
    expect(coordinates).toEqual([
      [40, 40, 100],
      [50, 50, 200],
    ]);
  });

  it('fills only the end whose airport coordinate is present', () => {
    const samples = [
      { coordinate: [40, 40] as const },
      { coordinate: [50, 50] as const },
    ];

    expect(
      buildPredictPointSegments({
        from: { lon: 0, lat: 0 },
        to: { lon: 10, lat: 10 },
        samples: samples.slice(0, 1),
      }),
    ).toEqual([]);
    expect(
      buildPredictPointSegments({
        from: null,
        to: { lon: 10, lat: 10 },
        samples,
      }),
    ).toEqual([{ end: 'arrival', from: [50, 50], to: [10, 10] }]);
    expect(
      buildPredictPointSegments({
        from: { lon: 0, lat: 0 },
        to: null,
        samples,
      }),
    ).toEqual([{ end: 'departure', from: [0, 0], to: [40, 40] }]);
    expect(
      buildPredictPointSegments({
        from: null,
        to: null,
        samples,
      }),
    ).toEqual([]);
  });
});
