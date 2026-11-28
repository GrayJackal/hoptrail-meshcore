import { Packet } from '@liamcottle/meshcore.js';

export const CONTACT_SOURCE_ADVERT_PACKET = 'advert-packet';
export const CONTACT_SOURCE_PUBLIC_KEY = 'public-key';
export const NODE_TYPE_CLIENT = 1;

const CONTACT_LINK_SCHEME_PATTERN = /^meshcore:\/\//i;
const ADD_CONTACT_LINK_PATTERN = /^contact\/add\/?\?(.*)$/is;
const PUBLIC_KEY_PATTERN = /^[0-9a-f]{64}$/i;
const WHOLE_HEXADECIMAL_BYTES_PATTERN = /^(?:[0-9a-f]{2})+$/i;
const HIGHEST_NODE_TYPE = 4;
const PUBLIC_KEY_BYTE_COUNT = 32;
const ADVERT_FLAGS_OFFSET_IN_PAYLOAD = 32 + 4 + 64;
const ADVERT_NODE_TYPE_MASK = 0x0f;

const NOT_A_CONTACT_TEXT = 'This is not a contact link or a public key of 64 hexadecimal characters';

// The link form that the MeshCore apps show as a QR code. It contains no position.
export function buildContactLink({ name, publicKey, nodeType }) {
  return `meshcore://contact/add?${new URLSearchParams({ name, public_key: publicKey, type: String(nodeType) })}`;
}

function readContactFromAdvertPacket(advertPacketBytes) {
  let packet;
  try {
    packet = Packet.fromBytes(advertPacketBytes);
  } catch {
    throw new Error('The contact link is damaged');
  }
  if (packet.getPayloadType() !== Packet.PAYLOAD_TYPE_ADVERT || packet.payload.length <= ADVERT_FLAGS_OFFSET_IN_PAYLOAD) throw new Error('The contact link is damaged');
  const advert = packet.parsePayload();
  return {
    source: CONTACT_SOURCE_ADVERT_PACKET,
    publicKey: Buffer.from(packet.payload.subarray(0, PUBLIC_KEY_BYTE_COUNT)).toString('hex'),
    name: String(advert.app_data?.name ?? '').trim(),
    nodeType: packet.payload[ADVERT_FLAGS_OFFSET_IN_PAYLOAD] & ADVERT_NODE_TYPE_MASK,
    advertPacketBytes,
  };
}

function readContactFromAddContactQuery(queryText) {
  const query = new URLSearchParams(queryText);
  const publicKey = (query.get('public_key') ?? '').trim();
  if (!PUBLIC_KEY_PATTERN.test(publicKey)) throw new Error('The contact link has no public key of 64 hexadecimal characters');
  const nodeType = Number.parseInt(query.get('type') ?? '', 10);
  return {
    source: CONTACT_SOURCE_PUBLIC_KEY,
    publicKey: publicKey.toLowerCase(),
    name: (query.get('name') ?? '').trim(),
    nodeType: nodeType >= NODE_TYPE_CLIENT && nodeType <= HIGHEST_NODE_TYPE ? nodeType : NODE_TYPE_CLIENT,
    advertPacketBytes: null,
  };
}

// The text is one of three forms: "meshcore://" with a full advert packet in hexadecimal, "meshcore://contact/add?" with
// a name and a public key, or a public key alone.
export function readContactFromLinkOrPublicKey(linkOrPublicKeyText) {
  const trimmedText = String(linkOrPublicKeyText ?? '').trim();
  if (!trimmedText) throw new Error('Paste a contact link or a public key');
  const textWithoutWhitespace = trimmedText.replace(/\s+/g, '');
  if (PUBLIC_KEY_PATTERN.test(textWithoutWhitespace)) {
    return { source: CONTACT_SOURCE_PUBLIC_KEY, publicKey: textWithoutWhitespace.toLowerCase(), name: '', nodeType: NODE_TYPE_CLIENT, advertPacketBytes: null };
  }
  if (!CONTACT_LINK_SCHEME_PATTERN.test(trimmedText)) throw new Error(NOT_A_CONTACT_TEXT);
  const addContactQuery = trimmedText.replace(CONTACT_LINK_SCHEME_PATTERN, '').match(ADD_CONTACT_LINK_PATTERN);
  if (addContactQuery) return readContactFromAddContactQuery(addContactQuery[1]);
  const advertPacketHex = textWithoutWhitespace.replace(CONTACT_LINK_SCHEME_PATTERN, '');
  if (!WHOLE_HEXADECIMAL_BYTES_PATTERN.test(advertPacketHex)) throw new Error(NOT_A_CONTACT_TEXT);
  return readContactFromAdvertPacket(Buffer.from(advertPacketHex, 'hex'));
}
