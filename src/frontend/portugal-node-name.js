// The naming rule of the Portuguese MeshCore network (meshcore.pt) for a client: the name, then "C" and one
// digit for the band, then "/M" when the node is mobile. Example: "Alex C8".
export const NODE_NAME_MAXIMUM_LENGTH = 23;

const BAND_DIGIT_433_MHZ = '4';
const BAND_DIGIT_868_MHZ = '8';
const BAND_DIGIT_2400_MHZ = '2';

export function findBandDigitForFrequency(frequencyMhz) {
  if (!Number.isFinite(frequencyMhz)) return BAND_DIGIT_868_MHZ;
  if (frequencyMhz < 600) return BAND_DIGIT_433_MHZ;
  if (frequencyMhz < 1500) return BAND_DIGIT_868_MHZ;
  return BAND_DIGIT_2400_MHZ;
}

export function buildPortugueseClientName({ customName, frequencyMhz, isMobile }) {
  const capitalizedName = String(customName ?? '').trim().replace(/\b\w+/g, (word) => word.charAt(0).toUpperCase() + word.slice(1));
  if (!capitalizedName) return '';
  return `${capitalizedName} C${findBandDigitForFrequency(frequencyMhz)}${isMobile ? '/M' : ''}`;
}

// Takes the custom part out of a name that follows the rule, so the form can show it again.
export function readCustomPartOfPortugueseClientName(nodeName) {
  const match = String(nodeName ?? '').match(/^(.*?) C[248](\/M)?$/i);
  return match ? { customName: match[1], isMobile: Boolean(match[2]) } : { customName: String(nodeName ?? ''), isMobile: false };
}
