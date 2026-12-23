export const SIGNAL_QUALITY_LEVELS = [
  { id: 'excellent', label: 'Excellent', rangeLabel: '8 dB or more', minimumSnr: 8, color: '#34d399' },
  { id: 'good', label: 'Good', rangeLabel: '3 to 8 dB', minimumSnr: 3, color: '#a3e635' },
  { id: 'fair', label: 'Fair', rangeLabel: '-3 to 3 dB', minimumSnr: -3, color: '#fbbf24' },
  { id: 'weak', label: 'Weak', rangeLabel: '-8 to -3 dB', minimumSnr: -8, color: '#fb923c' },
  { id: 'marginal', label: 'Marginal', rangeLabel: 'below -8 dB', minimumSnr: Number.NEGATIVE_INFINITY, color: '#f87171' },
];

export const UNKNOWN_SIGNAL_QUALITY = { id: 'unknown', label: 'Signal not reported', rangeLabel: '', color: '#94a3b8' };

export function findSignalQualityForSnr(snr) {
  if (!Number.isFinite(snr)) return UNKNOWN_SIGNAL_QUALITY;
  return SIGNAL_QUALITY_LEVELS.find((level) => snr >= level.minimumSnr) ?? UNKNOWN_SIGNAL_QUALITY;
}

export function formatSnr(snr) {
  if (!Number.isFinite(snr)) return 'n/a';
  return `${snr > 0 ? '+' : ''}${snr.toFixed(1)} dB`;
}

const LOWEST_DECODABLE_SNR_BY_SPREADING_FACTOR = { 5: -2.5, 6: -5, 7: -7.5, 8: -10, 9: -12.5, 10: -15, 11: -17.5, 12: -20 };
const DEFAULT_SPREADING_FACTOR = 8;
const SNR_MARGIN_FOR_FULL_HEALTH_DB = 15;
const HEALTH_COLOR_STEPS = [[75, '#34d399'], [50, '#a3e635'], [30, '#fbbf24'], [15, '#fb923c'], [0, '#f87171']];

// 0 % is the lowest SNR that a LoRa radio can decode at the spreading factor. 100 % is 15 dB above that limit.
export function calculateSignalHealthPercentage(snr, spreadingFactor) {
  if (!Number.isFinite(snr)) return Number.NaN;
  const lowestDecodableSnr = LOWEST_DECODABLE_SNR_BY_SPREADING_FACTOR[spreadingFactor] ?? LOWEST_DECODABLE_SNR_BY_SPREADING_FACTOR[DEFAULT_SPREADING_FACTOR];
  return Math.round(Math.min(1, Math.max(0, (snr - lowestDecodableSnr) / SNR_MARGIN_FOR_FULL_HEALTH_DB)) * 100);
}

export function findHealthColor(healthPercentage) {
  if (!Number.isFinite(healthPercentage)) return UNKNOWN_SIGNAL_QUALITY.color;
  return HEALTH_COLOR_STEPS.find(([minimumPercentage]) => healthPercentage >= minimumPercentage)[1];
}
