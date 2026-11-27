const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_DAY = 86400;

export function formatElapsedTimeSince(timestampMs, nowMs = Date.now()) {
  if (!Number.isFinite(timestampMs)) return 'never';
  const elapsedSeconds = Math.max(0, Math.round((nowMs - timestampMs) / 1000));
  if (elapsedSeconds < 45) return 'just now';
  if (elapsedSeconds < SECONDS_PER_HOUR) return `${Math.round(elapsedSeconds / SECONDS_PER_MINUTE)} min ago`;
  if (elapsedSeconds < SECONDS_PER_DAY) return `${Math.round(elapsedSeconds / SECONDS_PER_HOUR)} h ago`;
  return `${Math.round(elapsedSeconds / SECONDS_PER_DAY)} d ago`;
}

export function formatDurationFromMinutes(totalMinutes) {
  if (!Number.isFinite(totalMinutes)) return 'n/a';
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = Math.floor(totalMinutes % 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function formatClockTime(timestampMs, locale) {
  return new Date(timestampMs).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

export function formatDayHeading(timestampMs, locale, nowMs = Date.now()) {
  const startOfDay = (value) => new Date(value).setHours(0, 0, 0, 0);
  const dayDifference = Math.round((startOfDay(nowMs) - startOfDay(timestampMs)) / (SECONDS_PER_DAY * 1000));
  if (dayDifference === 0) return 'Today';
  if (dayDifference === 1) return 'Yesterday';
  return new Date(timestampMs).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' });
}

export function parseTimestampToMs(value) {
  if (value === null || value === undefined || value === '') return Number.NaN;
  if (typeof value === 'number') return value < 1e11 ? value * 1000 : value;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Number.NaN : parsed;
}
