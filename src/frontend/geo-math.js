const EARTH_RADIUS_KM = 6371;
const toRadians = (degrees) => (degrees * Math.PI) / 180;

export function hasValidPosition(node) {
  return Boolean(node) && Number.isFinite(node.latitude) && Number.isFinite(node.longitude) && (node.latitude !== 0 || node.longitude !== 0);
}

export function calculateDistanceKm(first, second) {
  const latitudeDelta = toRadians(second.latitude - first.latitude);
  const longitudeDelta = toRadians(second.longitude - first.longitude);
  const haversine = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(toRadians(first.latitude)) * Math.cos(toRadians(second.latitude)) * Math.sin(longitudeDelta / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(haversine));
}

export function formatDistance(distanceKm) {
  if (!Number.isFinite(distanceKm)) return '';
  return distanceKm < 1 ? `${Math.round(distanceKm * 1000)} m` : `${distanceKm < 10 ? distanceKm.toFixed(1) : Math.round(distanceKm)} km`;
}

// The arc is a quadratic Bezier curve. The control point sits beside the midpoint of the straight line.
export function buildCurvedPathBetweenPositions(start, end, curvature = 0.16, pointCount = 28) {
  const longitudeScale = Math.cos(toRadians((start.latitude + end.latitude) / 2));
  const deltaX = (end.longitude - start.longitude) * longitudeScale;
  const deltaY = end.latitude - start.latitude;
  const controlLatitude = (start.latitude + end.latitude) / 2 + deltaX * curvature;
  const controlLongitude = (start.longitude + end.longitude) / 2 - (deltaY * curvature) / (longitudeScale || 1);
  const points = [];
  for (let index = 0; index <= pointCount; index += 1) {
    const progress = index / pointCount;
    const inverse = 1 - progress;
    points.push([
      inverse * inverse * start.latitude + 2 * inverse * progress * controlLatitude + progress * progress * end.latitude,
      inverse * inverse * start.longitude + 2 * inverse * progress * controlLongitude + progress * progress * end.longitude,
    ]);
  }
  return points;
}
