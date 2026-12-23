const COMMAND_CODE_SEND_TRACE_PATH = 36;
const COMMAND_CODE_SEND_CONTROL_DATA = 55;
const TRACE_COMMAND_HEADER_BYTE_COUNT = 10;
const TRACE_WITHOUT_AUTHENTICATION_CODE = 0;
const TRACE_HOP_ID_SIZE_MASK = 0x03;
const TRACE_RETURN_HEADER_BYTE_COUNT = 11;
const HIGHEST_HOP_ID_SIZE_EXPONENT = 3;
const SNR_STEPS_PER_DECIBEL = 4;
const CONTROL_TYPE_MASK = 0xf0;
const CONTROL_TYPE_NODE_DISCOVERY_REQUEST = 0x80;
const CONTROL_TYPE_NODE_DISCOVERY_ANSWER = 0x90;
const NODE_TYPE_MASK = 0x0f;
const NODE_TYPE_REPEATER = 2;
const NODE_TYPE_ROOM_SERVER = 3;
const NODE_TYPE_SENSOR = 4;
const NODE_TYPES_ASKED_TO_ANSWER_DISCOVERY = [NODE_TYPE_REPEATER, NODE_TYPE_ROOM_SERVER, NODE_TYPE_SENSOR];
const DISCOVERY_REQUEST_FRAME_BYTE_COUNT = 11;
const DISCOVERY_ANSWER_HEADER_BYTE_COUNT = 6;
const SHORTEST_KEY_IN_DISCOVERY_ANSWER_BYTE_COUNT = 8;
const ANSWERS_OF_ANY_AGE = 0;

// The radio sends the packet along the hop IDs in the given order. The flags give the size of a hop ID as a power of two.
export function buildTracePathCommandFrame({ tag, hopIdsHex, hopIdByteCount }) {
  const hopIdSizeExponent = Math.log2(hopIdByteCount);
  if (!Number.isInteger(hopIdSizeExponent) || hopIdSizeExponent < 0 || hopIdSizeExponent > HIGHEST_HOP_ID_SIZE_EXPONENT) throw new Error('A hop ID in a trace has 1, 2, 4 or 8 bytes');
  if (hopIdsHex.some((hopIdHex) => hopIdHex.length !== hopIdByteCount * 2)) throw new Error('A hop ID in the trace has the wrong size');
  const pathBytes = Buffer.from(hopIdsHex.join(''), 'hex');
  const frame = Buffer.alloc(TRACE_COMMAND_HEADER_BYTE_COUNT + pathBytes.length);
  frame.writeUInt8(COMMAND_CODE_SEND_TRACE_PATH, 0);
  frame.writeUInt32LE(tag, 1);
  frame.writeUInt32LE(TRACE_WITHOUT_AUTHENTICATION_CODE, 5);
  frame.writeUInt8(hopIdSizeExponent, 9);
  pathBytes.copy(frame, TRACE_COMMAND_HEADER_BYTE_COUNT);
  return frame;
}

// The bytes are the frame of the radio without its first byte, the frame code. Each relay on the path added the
// SNR at which it received the packet. The last SNR is the SNR at the radio.
export function readTraceReturnFrameBody(frameBodyBytes) {
  const bytes = Buffer.from(frameBodyBytes);
  if (bytes.length < TRACE_RETURN_HEADER_BYTE_COUNT) throw new Error('The trace answer of the radio is too short');
  const pathByteCount = bytes.readUInt8(1);
  const hopIdByteCount = 1 << (bytes.readUInt8(2) & TRACE_HOP_ID_SIZE_MASK);
  const hopCount = Math.floor(pathByteCount / hopIdByteCount);
  const snrOffset = TRACE_RETURN_HEADER_BYTE_COUNT + pathByteCount;
  if (bytes.length < snrOffset + hopCount + 1) throw new Error('The trace answer of the radio is too short');
  const hopIdsHex = [];
  const snrAtEachHopDb = [];
  for (let hopIndex = 0; hopIndex < hopCount; hopIndex += 1) {
    const hopIdOffset = TRACE_RETURN_HEADER_BYTE_COUNT + hopIndex * hopIdByteCount;
    hopIdsHex.push(bytes.subarray(hopIdOffset, hopIdOffset + hopIdByteCount).toString('hex'));
    snrAtEachHopDb.push(bytes.readInt8(snrOffset + hopIndex) / SNR_STEPS_PER_DECIBEL);
  }
  return { tag: bytes.readUInt32LE(3), hopIdsHex, snrAtEachHopDb, snrAtRadioDb: bytes.readInt8(snrOffset + hopCount) / SNR_STEPS_PER_DECIBEL };
}

// No repeater relays the request, so only the nodes in direct range of the radio receive it.
export function buildNodeDiscoveryRequestFrame({ tag }) {
  const frame = Buffer.alloc(DISCOVERY_REQUEST_FRAME_BYTE_COUNT);
  frame.writeUInt8(COMMAND_CODE_SEND_CONTROL_DATA, 0);
  frame.writeUInt8(CONTROL_TYPE_NODE_DISCOVERY_REQUEST, 1);
  frame.writeUInt8(NODE_TYPES_ASKED_TO_ANSWER_DISCOVERY.reduce((nodeTypeBits, nodeType) => nodeTypeBits | (1 << nodeType), 0), 2);
  frame.writeUInt32LE(tag, 3);
  frame.writeUInt32LE(ANSWERS_OF_ANY_AGE, 7);
  return frame;
}

// Gives null for control data that is not an answer to a discovery request.
export function readNodeDiscoveryAnswer(controlPayloadBytes) {
  const bytes = Buffer.from(controlPayloadBytes);
  if (bytes.length < DISCOVERY_ANSWER_HEADER_BYTE_COUNT + SHORTEST_KEY_IN_DISCOVERY_ANSWER_BYTE_COUNT) return null;
  if ((bytes.readUInt8(0) & CONTROL_TYPE_MASK) !== CONTROL_TYPE_NODE_DISCOVERY_ANSWER) return null;
  return {
    nodeType: bytes.readUInt8(0) & NODE_TYPE_MASK,
    snrOfRadioAtNodeDb: bytes.readInt8(1) / SNR_STEPS_PER_DECIBEL,
    tag: bytes.readUInt32LE(2),
    publicKey: bytes.subarray(DISCOVERY_ANSWER_HEADER_BYTE_COUNT).toString('hex'),
  };
}
