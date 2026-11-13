import type { Region } from "../../../shared/src/index.ts";

/** Convert a location using the published camera origin. */
export function locationToEnu(lat: number, lon: number, h: number, origin: Region["origin"]): [number, number, number] {
  const rad = Math.PI / 180, eccentricity = (1 / 298.257223563) * (2 - 1 / 298.257223563);
  const ecef = (lat: number, lon: number, height: number) => {
    const phi = lat * rad, lambda = lon * rad;
    const n = 6378137 / Math.sqrt(1 - eccentricity * Math.sin(phi) ** 2);
    return [(n + height) * Math.cos(phi) * Math.cos(lambda), (n + height) * Math.cos(phi) * Math.sin(lambda), (n * (1 - eccentricity) + height) * Math.sin(phi)];
  };
  const point = ecef(lat, lon, h), start = ecef(origin.lat, origin.lon, origin.h);
  const [x, y, z] = point.map((value, i) => value - start[i]);
  const phi = origin.lat * rad, lambda = origin.lon * rad;
  return [-Math.sin(lambda) * x + Math.cos(lambda) * y,
    -Math.sin(phi) * Math.cos(lambda) * x - Math.sin(phi) * Math.sin(lambda) * y + Math.cos(phi) * z,
    Math.cos(phi) * Math.cos(lambda) * x + Math.cos(phi) * Math.sin(lambda) * y + Math.sin(phi) * z];
}

export function projectLocation(lat: number, lon: number, h: number, origin: Region["origin"], matrix: number[][]): [number, number] {
  const enu = locationToEnu(lat, lon, h, origin);
  return matrix.map(row => row.reduce((sum, value, i) => sum + value * enu[i], 0)) as [number, number];
}
