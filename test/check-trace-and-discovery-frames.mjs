import assert from 'node:assert/strict';
import { buildNodeDiscoveryRequestFrame, buildTracePathCommandFrame, readNodeDiscoveryAnswer, readTraceReturnFrameBody } from '../src/backend/trace-and-discovery-frames.js';

const traceCommandFrame = buildTracePathCommandFrame({ tag: 0x01020304, hopIdsHex: ['a1b2', 'c3d4', 'a1b2'], hopIdByteCount: 2 });
assert.equal(traceCommandFrame.toString('hex'), '24' + '04030201' + '00000000' + '01' + 'a1b2c3d4a1b2');
assert.equal(buildTracePathCommandFrame({ tag: 1, hopIdsHex: ['a1'], hopIdByteCount: 1 }).readUInt8(9), 0);
assert.throws(() => buildTracePathCommandFrame({ tag: 1, hopIdsHex: ['a1b2c3'], hopIdByteCount: 3 }));
assert.throws(() => buildTracePathCommandFrame({ tag: 1, hopIdsHex: ['a1'], hopIdByteCount: 2 }));

// Frame body: reserved, path byte count, flags, tag, authentication code, hop IDs, one SNR for each hop, SNR at the radio.
const returnedTrace = readTraceReturnFrameBody(Buffer.from('00' + '06' + '01' + '04030201' + '00000000' + 'a1b2c3d4a1b2' + '26' + 'e7' + '22' + '29', 'hex'));
assert.deepEqual(returnedTrace, { tag: 0x01020304, hopIdsHex: ['a1b2', 'c3d4', 'a1b2'], snrAtEachHopDb: [9.5, -6.25, 8.5], snrAtRadioDb: 10.25 });
const returnedTraceWithShortHopIds = readTraceReturnFrameBody(Buffer.from('00' + '02' + '00' + '04030201' + '00000000' + 'a1c3' + '04' + 'fc' + '08', 'hex'));
assert.deepEqual(returnedTraceWithShortHopIds.snrAtEachHopDb, [1, -1]);
assert.equal(returnedTraceWithShortHopIds.snrAtRadioDb, 2);
assert.throws(() => readTraceReturnFrameBody(Buffer.from('000601040302010000', 'hex')));

const discoveryRequestFrame = buildNodeDiscoveryRequestFrame({ tag: 0x0a0b0c0d });
assert.equal(discoveryRequestFrame.toString('hex'), '37' + '80' + '1c' + '0d0c0b0a' + '00000000');

const publicKeyHex = 'ab'.repeat(32);
assert.deepEqual(readNodeDiscoveryAnswer(Buffer.from('92' + 'ee' + '0d0c0b0a' + publicKeyHex, 'hex')), { nodeType: 2, snrOfRadioAtNodeDb: -4.5, tag: 0x0a0b0c0d, publicKey: publicKeyHex });
assert.equal(readNodeDiscoveryAnswer(Buffer.from('80' + '04' + '0d0c0b0a' + '00000000' + '0000', 'hex')), null);
assert.equal(readNodeDiscoveryAnswer(Buffer.from('92ee0d0c0b0a', 'hex')), null);

console.log('trace and discovery frames: all checks passed');
