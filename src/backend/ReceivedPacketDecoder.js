import { createDecipheriv, createHash, createHmac } from 'node:crypto';
import { Packet } from '@liamcottle/meshcore.js';

const CHANNEL_KEY_BYTE_COUNT = 16;
const HMAC_KEY_BYTE_COUNT = 32;
const CHANNEL_MAC_BYTE_COUNT = 2;
const AES_BLOCK_BYTE_COUNT = 16;
const TIMESTAMP_BYTE_COUNT = 4;
const TEXT_FLAGS_BYTE_COUNT = 1;
const COORDINATE_SCALE = 1e6;
const TRACE_TAG_BYTE_COUNT = 4;

const toHex = (bytes) => Buffer.from(bytes).toString('hex');

// A channel packet starts with one byte of the SHA-256 hash of the channel key. The radio gives the keys of its
// channels, so this class can decrypt the channel packets that the radio hears, also the copies that repeaters relay.
export class ReceivedPacketDecoder {
  constructor() {
    this.channelKeysByHashByte = new Map();
  }

  setChannels(channels) {
    this.channelKeysByHashByte.clear();
    for (const channel of channels) {
      if (!channel.secret || channel.secret.length < CHANNEL_KEY_BYTE_COUNT) continue;
      const channelKey = Buffer.from(channel.secret).subarray(0, CHANNEL_KEY_BYTE_COUNT);
      if (channelKey.every((byte) => byte === 0)) continue;
      const hashByte = createHash('sha256').update(channelKey).digest()[0];
      const hmacKey = Buffer.alloc(HMAC_KEY_BYTE_COUNT);
      channelKey.copy(hmacKey);
      if (!this.channelKeysByHashByte.has(hashByte)) this.channelKeysByHashByte.set(hashByte, []);
      this.channelKeysByHashByte.get(hashByte).push({ channelIndex: channel.channelIndex, channelKey, hmacKey });
    }
  }

  decodeReceivedPacket(rawPacketBytes) {
    let packet;
    try {
      packet = Packet.fromBytes(rawPacketBytes);
    } catch {
      return null;
    }
    const decodedPacket = {
      payloadType: packet.getPayloadType(),
      payloadTypeName: packet.getPayloadTypeString(),
      routeTypeName: packet.getRouteTypeString(),
      hopIdByteCount: packet.getPathHashSize(),
      hopIds: packet.getPathHashes().map(toHex),
      channelMessage: null,
      advert: null,
      tracePacket: null,
    };
    if (decodedPacket.payloadType === Packet.PAYLOAD_TYPE_GRP_TXT) decodedPacket.channelMessage = this.decryptChannelMessage(packet.payload);
    if (decodedPacket.payloadType === Packet.PAYLOAD_TYPE_ADVERT) decodedPacket.advert = this.readAdvert(packet);
    if (decodedPacket.payloadType === Packet.PAYLOAD_TYPE_TRACE) decodedPacket.tracePacket = this.readTracePacket(packet);
    return decodedPacket;
  }

  decryptChannelMessage(payload) {
    if (payload.length < 1 + CHANNEL_MAC_BYTE_COUNT + AES_BLOCK_BYTE_COUNT) return null;
    const payloadBuffer = Buffer.from(payload);
    const receivedMac = payloadBuffer.subarray(1, 1 + CHANNEL_MAC_BYTE_COUNT);
    const ciphertext = payloadBuffer.subarray(1 + CHANNEL_MAC_BYTE_COUNT);
    if (ciphertext.length % AES_BLOCK_BYTE_COUNT !== 0) return null;
    for (const { channelIndex, channelKey, hmacKey } of this.channelKeysByHashByte.get(payloadBuffer[0]) ?? []) {
      // Two channels can share a hash byte. The MAC shows which key is correct.
      const expectedMac = createHmac('sha256', hmacKey).update(ciphertext).digest().subarray(0, CHANNEL_MAC_BYTE_COUNT);
      if (!expectedMac.equals(receivedMac)) continue;
      const decipher = createDecipheriv('aes-128-ecb', channelKey, null);
      decipher.setAutoPadding(false);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      const textBytes = plaintext.subarray(TIMESTAMP_BYTE_COUNT + TEXT_FLAGS_BYTE_COUNT);
      const textEnd = textBytes.indexOf(0);
      return {
        channelIndex,
        senderTimestamp: plaintext.readUInt32LE(0),
        text: textBytes.subarray(0, textEnd < 0 ? textBytes.length : textEnd).toString('utf8'),
      };
    }
    return null;
  }

  // In a trace packet, the path holds one SNR for each relay that the packet passed. The payload starts with the tag.
  readTracePacket(packet) {
    const payloadBuffer = Buffer.from(packet.payload);
    if (payloadBuffer.length < TRACE_TAG_BYTE_COUNT) return null;
    return { tag: payloadBuffer.readUInt32LE(0), passedRelayCount: packet.path.length };
  }

  readAdvert(packet) {
    try {
      const parsedAdvert = packet.parsePayload();
      const applicationData = parsedAdvert.app_data ?? {};
      const hasPosition = Number.isFinite(applicationData.lat) && Number.isFinite(applicationData.lon) && (applicationData.lat !== 0 || applicationData.lon !== 0);
      return {
        publicKey: toHex(parsedAdvert.public_key),
        name: applicationData.name ?? null,
        type: applicationData.type ?? null,
        latitude: hasPosition ? applicationData.lat / COORDINATE_SCALE : null,
        longitude: hasPosition ? applicationData.lon / COORDINATE_SCALE : null,
      };
    } catch {
      return null;
    }
  }
}
