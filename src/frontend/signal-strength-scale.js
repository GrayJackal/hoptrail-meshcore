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
