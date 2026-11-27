const PRESET_LIST_URL = 'https://api.meshcore.nz/api/v1/config';
const REQUEST_TIMEOUT_MS = 8000;
const PORTUGAL_HOP_ID_BYTE_COUNT = 2;

// The list that the MeshCore apps use is on the internet. These presets apply when it is not reachable.
const FALLBACK_PRESETS = [
  { title: 'Portugal 868', frequencyMhz: 869.618, bandwidthKhz: 62.5, spreadingFactor: 7, codingRate: 6, hopIdByteCount: PORTUGAL_HOP_ID_BYTE_COUNT },
  { title: 'Portugal 433', frequencyMhz: 433.375, bandwidthKhz: 62.5, spreadingFactor: 9, codingRate: 6, hopIdByteCount: PORTUGAL_HOP_ID_BYTE_COUNT },
  { title: 'EU/UK (Narrow)', frequencyMhz: 869.618, bandwidthKhz: 62.5, spreadingFactor: 8, codingRate: 8, hopIdByteCount: null },
];

export async function loadRadioPresets() {
  try {
    const response = await fetch(PRESET_LIST_URL, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const entries = (await response.json()).config.suggested_radio_settings.entries;
    const presets = entries.map((entry) => ({
      title: entry.title,
      frequencyMhz: Number(entry.frequency),
      bandwidthKhz: Number(entry.bandwidth),
      spreadingFactor: Number(entry.spreading_factor),
      codingRate: Number(entry.coding_rate),
      // The Portuguese network moved to hop IDs of 2 bytes on 2 July 2026. The list does not say this yet.
      hopIdByteCount: entry.network_settings?.path_hash_size ?? (/^Portugal/.test(entry.title) ? PORTUGAL_HOP_ID_BYTE_COUNT : null),
    })).filter((preset) => [preset.frequencyMhz, preset.bandwidthKhz, preset.spreadingFactor, preset.codingRate].every(Number.isFinite));
    if (presets.length > 0) return { presets, isFromInternet: true };
  } catch {
    // The fallback list applies.
  }
  return { presets: FALLBACK_PRESETS, isFromInternet: false };
}
