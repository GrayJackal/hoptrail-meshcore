import { randomBytes } from 'node:crypto';
import { CayenneLpp } from '@liamcottle/meshcore.js';

const STATUS_MINIMUM_BYTE_COUNT = 48;
const SNR_STEPS_PER_DECIBEL = 4;
const REQUEST_TYPE_NEIGHBOUR_LIST = 0x06;
const NEIGHBOUR_LIST_REQUEST_VERSION = 0;
const NEIGHBOUR_ORDER_NEWEST_FIRST = 0;
const NEIGHBOUR_LIST_HEADER_BYTE_COUNT = 4;
const NEIGHBOUR_HEARD_TIME_AND_SNR_BYTE_COUNT = 5;

export const SENSOR_KIND_TEMPERATURE = 'temperature';
export const SENSOR_KIND_HUMIDITY = 'humidity';
export const SENSOR_KIND_PRESSURE = 'pressure';
export const SENSOR_KIND_VOLTAGE = 'voltage';
export const SENSOR_KIND_CURRENT = 'current';
export const SENSOR_KIND_POWER = 'power';
export const SENSOR_KIND_LUMINOSITY = 'luminosity';
export const SENSOR_KIND_ALTITUDE = 'altitude';
export const SENSOR_KIND_PERCENTAGE = 'percentage';

const SENSOR_KIND_BY_LPP_TYPE = new Map([
  [CayenneLpp.LPP_TEMPERATURE, SENSOR_KIND_TEMPERATURE],
  [CayenneLpp.LPP_RELATIVE_HUMIDITY, SENSOR_KIND_HUMIDITY],
  [CayenneLpp.LPP_BAROMETRIC_PRESSURE, SENSOR_KIND_PRESSURE],
  [CayenneLpp.LPP_VOLTAGE, SENSOR_KIND_VOLTAGE],
  [CayenneLpp.LPP_CURRENT, SENSOR_KIND_CURRENT],
  [CayenneLpp.LPP_POWER, SENSOR_KIND_POWER],
  [CayenneLpp.LPP_LUMINOSITY, SENSOR_KIND_LUMINOSITY],
  [CayenneLpp.LPP_ALTITUDE, SENSOR_KIND_ALTITUDE],
  [CayenneLpp.LPP_PERCENTAGE, SENSOR_KIND_PERCENTAGE],
]);

// The byte order follows the RepeaterStats structure of the MeshCore repeater firmware.
export function parseRepeaterStatus(statusBytes) {
  const bytes = Buffer.from(statusBytes);
  if (bytes.length < STATUS_MINIMUM_BYTE_COUNT) throw new Error('The status answer of the repeater is too short');
  // An old firmware sends a status without the last two counters.
  const readCounterWhenPresent = (offset) => (bytes.length >= offset + 4 ? bytes.readUInt32LE(offset) : null);
  return {
    batteryMillivolts: bytes.readUInt16LE(0),
    transmitQueueLength: bytes.readUInt16LE(2),
    noiseFloorDbm: bytes.readInt16LE(4),
    lastRssiDbm: bytes.readInt16LE(6),
    packetsReceived: bytes.readUInt32LE(8),
    packetsSent: bytes.readUInt32LE(12),
    transmitAirTimeSeconds: bytes.readUInt32LE(16),
    uptimeSeconds: bytes.readUInt32LE(20),
    floodPacketsSent: bytes.readUInt32LE(24),
    directPacketsSent: bytes.readUInt32LE(28),
    floodPacketsReceived: bytes.readUInt32LE(32),
    directPacketsReceived: bytes.readUInt32LE(36),
    errorEventFlags: bytes.readUInt16LE(40),
    lastSnrDb: bytes.readInt16LE(42) / SNR_STEPS_PER_DECIBEL,
    directDuplicates: bytes.readUInt16LE(44),
    floodDuplicates: bytes.readUInt16LE(46),
    receiveAirTimeSeconds: readCounterWhenPresent(48),
    receiveErrors: readCounterWhenPresent(52),
  };
}

// A position reading is left out. The map takes the position of the repeater from its advert.
export function parseSensorReadings(cayenneLppBytes) {
  return CayenneLpp.parse(cayenneLppBytes)
    .filter((reading) => SENSOR_KIND_BY_LPP_TYPE.has(reading.type) && Number.isFinite(reading.value))
    .map((reading) => ({ channel: reading.channel, kind: SENSOR_KIND_BY_LPP_TYPE.get(reading.type), value: reading.value }));
}

// The random bytes make each request a different packet, so the mesh does not drop it as a duplicate.
export function buildNeighbourListRequest({ maximumNeighbourCount, keyPrefixByteCount }) {
  const request = Buffer.alloc(11);
  request.writeUInt8(REQUEST_TYPE_NEIGHBOUR_LIST, 0);
  request.writeUInt8(NEIGHBOUR_LIST_REQUEST_VERSION, 1);
  request.writeUInt8(maximumNeighbourCount, 2);
  request.writeUInt16LE(0, 3);
  request.writeUInt8(NEIGHBOUR_ORDER_NEWEST_FIRST, 5);
  request.writeUInt8(keyPrefixByteCount, 6);
  randomBytes(4).copy(request, 7);
  return request;
}

export function parseNeighbourList({ answerBytes, keyPrefixByteCount, answerReceivedAtMs }) {
  const bytes = Buffer.from(answerBytes);
  if (bytes.length < NEIGHBOUR_LIST_HEADER_BYTE_COUNT) throw new Error('The neighbour answer of the repeater is too short');
  const totalNeighbourCount = bytes.readUInt16LE(0);
  const listedNeighbourCount = bytes.readUInt16LE(2);
  const entryByteCount = keyPrefixByteCount + NEIGHBOUR_HEARD_TIME_AND_SNR_BYTE_COUNT;
  const neighbours = [];
  for (let entryIndex = 0; entryIndex < listedNeighbourCount; entryIndex += 1) {
    const entryOffset = NEIGHBOUR_LIST_HEADER_BYTE_COUNT + entryIndex * entryByteCount;
    if (entryOffset + entryByteCount > bytes.length) break;
    const heardSecondsAgo = bytes.readUInt32LE(entryOffset + keyPrefixByteCount);
    neighbours.push({
      publicKeyPrefix: bytes.subarray(entryOffset, entryOffset + keyPrefixByteCount).toString('hex'),
      lastHeardMs: answerReceivedAtMs - heardSecondsAgo * 1000,
      snr: bytes.readInt8(entryOffset + keyPrefixByteCount + 4) / SNR_STEPS_PER_DECIBEL,
    });
  }
  return { totalNeighbourCount, neighbours };
}
