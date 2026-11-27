import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const GLOBAL_NODE_MAP_URL = 'https://map.meshcore.dev/api/v1/nodes';
const PORTUGAL_NODE_NAMES_URL = 'https://www.meshcore.pt/api/nodes/directory';
const REQUEST_HEADERS = { 'User-Agent': 'hoptrail-meshcore' };
const RADIUS_AROUND_MESH_KM = 400;
const MAXIMUM_CACHE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 120000;
const EARTH_RADIUS_KM = 6371;
const DEGREES_TO_RADIANS = Math.PI / 180;

const hasPosition = (latitude, longitude) => Number.isFinite(latitude) && Number.isFinite(longitude) && (latitude !== 0 || longitude !== 0);

const findMedian = (numbers) => {
  const sortedNumbers = [...numbers].sort((first, second) => first - second);
  const middleIndex = Math.floor(sortedNumbers.length / 2);
  return sortedNumbers.length % 2 ? sortedNumbers[middleIndex] : (sortedNumbers[middleIndex - 1] + sortedNumbers[middleIndex]) / 2;
};

const measureDistanceKm = (first, second) => {
  const latitudeDelta = (second.latitude - first.latitude) * DEGREES_TO_RADIANS;
  const longitudeDelta = (second.longitude - first.longitude) * DEGREES_TO_RADIANS;
  const haversine = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(first.latitude * DEGREES_TO_RADIANS) * Math.cos(second.latitude * DEGREES_TO_RADIANS) * Math.sin(longitudeDelta / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(haversine));
};

const downloadJson = async (url) => {
  const response = await fetch(url, { headers: REQUEST_HEADERS, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
  return response.json();
};

// The public MeshCore map gives the positions of the repeaters that the radio does not know. The app has no
// built-in region. It keeps the public nodes that are near the nodes the radio knows already.
export class PublicNodeDirectory {
  constructor(cacheFilePath) {
    this.cacheFilePath = cacheFilePath;
    this.directory = { generatedAt: null, sources: [], nodes: [] };
  }

  loadFromCacheFile() {
    if (!existsSync(this.cacheFilePath)) return;
    try {
      const cachedDirectory = JSON.parse(readFileSync(this.cacheFilePath, 'utf8'));
      if (Array.isArray(cachedDirectory.nodes)) this.directory = cachedDirectory;
    } catch {
      // A damaged cache file is ignored. The next download replaces it.
    }
  }

  isOlderThanMaximumAge() {
    return !this.directory.generatedAt || Date.now() - Date.parse(this.directory.generatedAt) > MAXIMUM_CACHE_AGE_MS;
  }

  wasMadeForSameNetworkConventions(shouldIncludePortugueseNodeNames) {
    return this.directory.wasMadeWithPortugueseNodeNames === Boolean(shouldIncludePortugueseNodeNames);
  }

  // The median is the centre, so one contact that is far away does not move the area.
  async downloadNodesNearPositions({ knownPositions, shouldIncludePortugueseNodeNames }) {
    const centre = { latitude: findMedian(knownPositions.map((position) => position.latitude)), longitude: findMedian(knownPositions.map((position) => position.longitude)) };
    const nodesByPublicKey = new Map();
    const sources = [GLOBAL_NODE_MAP_URL];
    for (const node of await downloadJson(GLOBAL_NODE_MAP_URL)) {
      if (!hasPosition(node.adv_lat, node.adv_lon)) continue;
      if (measureDistanceKm(centre, { latitude: node.adv_lat, longitude: node.adv_lon }) > RADIUS_AROUND_MESH_KM) continue;
      const publicKey = String(node.public_key).toLowerCase();
      nodesByPublicKey.set(publicKey, { publicKey, name: node.adv_name, type: node.type, latitude: node.adv_lat, longitude: node.adv_lon, lastAdvert: node.last_advert });
    }
    if (shouldIncludePortugueseNodeNames) {
      try {
        for (const node of (await downloadJson(PORTUGAL_NODE_NAMES_URL)).nodes ?? []) {
          const publicKey = String(node.pubKey).toLowerCase();
          nodesByPublicKey.set(publicKey, { publicKey, type: node.type, ...nodesByPublicKey.get(publicKey), name: node.name });
        }
        sources.push(PORTUGAL_NODE_NAMES_URL);
      } catch {
        // The positions are complete without these names.
      }
    }
    this.directory = { generatedAt: new Date().toISOString(), sources, wasMadeWithPortugueseNodeNames: Boolean(shouldIncludePortugueseNodeNames), nodes: [...nodesByPublicKey.values()].sort((first, second) => first.publicKey.localeCompare(second.publicKey)) };
    mkdirSync(dirname(this.cacheFilePath), { recursive: true });
    const temporaryFilePath = `${this.cacheFilePath}.tmp`;
    writeFileSync(temporaryFilePath, JSON.stringify(this.directory));
    renameSync(temporaryFilePath, this.cacheFilePath);
    return { nodeCount: this.directory.nodes.length };
  }

  removeAllNodesAndCacheFile() {
    this.directory = { generatedAt: null, sources: [], nodes: [] };
    rmSync(this.cacheFilePath, { force: true });
  }

  buildJsonText() {
    return JSON.stringify(this.directory);
  }
}
