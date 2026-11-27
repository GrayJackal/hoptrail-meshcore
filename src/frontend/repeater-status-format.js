const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_DAY = 86400;
const LITHIUM_CELL_MINIMUM_MILLIVOLTS = 3000;
const LITHIUM_CELL_MAXIMUM_MILLIVOLTS = 4300;
// The resting voltage of one lithium-ion cell and the charge that it shows.
const LITHIUM_CELL_CHARGE_CURVE = [[4200, 100], [4100, 90], [4000, 80], [3950, 70], [3870, 60], [3840, 50], [3800, 40], [3770, 30], [3730, 20], [3690, 10], [3500, 3], [3300, 0]];
const LOW_CHARGE_PERCENT = 20;
const MEDIUM_CHARGE_PERCENT = 50;

export const BATTERY_LEVEL_UNKNOWN = 'unknown';
export const BATTERY_LEVEL_GOOD = 'good';
export const BATTERY_LEVEL_MEDIUM = 'medium';
export const BATTERY_LEVEL_LOW = 'low';

const SENSOR_LABEL_AND_UNIT_BY_KIND = {
  temperature: { label: 'Temperature', unit: '°C', fractionDigits: 1 },
  humidity: { label: 'Humidity', unit: '%', fractionDigits: 0 },
  pressure: { label: 'Air pressure', unit: 'hPa', fractionDigits: 1 },
  voltage: { label: 'Voltage', unit: 'V', fractionDigits: 2 },
  current: { label: 'Current', unit: 'A', fractionDigits: 3 },
  power: { label: 'Power', unit: 'W', fractionDigits: 0 },
  luminosity: { label: 'Light', unit: 'lx', fractionDigits: 0 },
  altitude: { label: 'Altitude', unit: 'm', fractionDigits: 0 },
  percentage: { label: 'Level', unit: '%', fractionDigits: 0 },
};

// A repeater without a battery sensor reports 0.
export function hasBatteryReading(status) {
  return Number.isFinite(status?.batteryMillivolts) && status.batteryMillivolts > 0;
}

export function formatBatteryVoltage(batteryMillivolts) {
  return `${(batteryMillivolts / 1000).toFixed(2)} V`;
}

// The estimate is valid for one lithium-ion cell only. A voltage outside the range of such a cell gives null.
export function estimateLithiumCellChargePercent(batteryMillivolts) {
  if (!Number.isFinite(batteryMillivolts) || batteryMillivolts < LITHIUM_CELL_MINIMUM_MILLIVOLTS || batteryMillivolts > LITHIUM_CELL_MAXIMUM_MILLIVOLTS) return null;
  if (batteryMillivolts >= LITHIUM_CELL_CHARGE_CURVE[0][0]) return 100;
  for (let pointIndex = 1; pointIndex < LITHIUM_CELL_CHARGE_CURVE.length; pointIndex += 1) {
    const [upperMillivolts, upperPercent] = LITHIUM_CELL_CHARGE_CURVE[pointIndex - 1];
    const [lowerMillivolts, lowerPercent] = LITHIUM_CELL_CHARGE_CURVE[pointIndex];
    if (batteryMillivolts >= lowerMillivolts) return Math.round(lowerPercent + ((batteryMillivolts - lowerMillivolts) / (upperMillivolts - lowerMillivolts)) * (upperPercent - lowerPercent));
  }
  return 0;
}

export function findBatteryLevel(batteryMillivolts) {
  const chargePercent = estimateLithiumCellChargePercent(batteryMillivolts);
  if (chargePercent === null) return BATTERY_LEVEL_UNKNOWN;
  if (chargePercent < LOW_CHARGE_PERCENT) return BATTERY_LEVEL_LOW;
  return chargePercent < MEDIUM_CHARGE_PERCENT ? BATTERY_LEVEL_MEDIUM : BATTERY_LEVEL_GOOD;
}

export function formatUptime(uptimeSeconds) {
  if (!Number.isFinite(uptimeSeconds)) return 'n/a';
  const days = Math.floor(uptimeSeconds / SECONDS_PER_DAY);
  const hours = Math.floor((uptimeSeconds % SECONDS_PER_DAY) / SECONDS_PER_HOUR);
  const minutes = Math.floor((uptimeSeconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
  if (days > 0) return `${days} d ${hours} h`;
  if (hours > 0) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}

// The share of the uptime that the repeater spent on transmission or on reception.
export function formatAirTimeShare(airTimeSeconds, uptimeSeconds) {
  if (!Number.isFinite(airTimeSeconds) || !Number.isFinite(uptimeSeconds) || uptimeSeconds <= 0) return 'n/a';
  const sharePercent = (airTimeSeconds / uptimeSeconds) * 100;
  return `${sharePercent < 10 ? sharePercent.toFixed(1) : Math.round(sharePercent)}%`;
}

export function formatSensorReading(sensorReading) {
  const { label, unit, fractionDigits } = SENSOR_LABEL_AND_UNIT_BY_KIND[sensorReading.kind] ?? { label: sensorReading.kind, unit: '', fractionDigits: 2 };
  return { label, valueText: `${sensorReading.value.toFixed(fractionDigits)} ${unit}`.trim() };
}

export function findFirstTemperatureReading(sensorReadings) {
  return (sensorReadings ?? []).find((sensorReading) => sensorReading.kind === 'temperature') ?? null;
}
