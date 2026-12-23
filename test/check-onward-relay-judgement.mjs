import assert from 'node:assert/strict';
import {
  ONWARD_RELAY_CHECK_FAILED, ONWARD_RELAY_COUNTER_IS_FULL, ONWARD_RELAY_HEARD, ONWARD_RELAY_NOT_HEARD, ONWARD_RELAY_REPEATER_DID_NOT_SEND, ONWARD_RELAY_UNCLEAR,
  judgeOnwardRelayFromCounters, readFloodPacketCountersFromRepeaterStatus,
} from '../src/backend/onward-relay-judgement.js';

const countersBeforeSend = { sentFlood: 100, receivedFlood: 200, floodDuplicates: 50 };
const judgeAfterChangeOfCounters = (sentFlood, receivedFlood, floodDuplicates) => judgeOnwardRelayFromCounters(countersBeforeSend, { sentFlood: 100 + sentFlood, receivedFlood: 200 + receivedFlood, floodDuplicates: 50 + floodDuplicates });

assert.deepEqual(judgeAfterChangeOfCounters(1, 3, 2), { outcome: ONWARD_RELAY_HEARD, repeatCount: 2 });
assert.deepEqual(judgeAfterChangeOfCounters(1, 1, 0), { outcome: ONWARD_RELAY_NOT_HEARD, repeatCount: 0 });
assert.deepEqual(judgeAfterChangeOfCounters(0, 0, 0), { outcome: ONWARD_RELAY_REPEATER_DID_NOT_SEND, repeatCount: 0 });
assert.deepEqual(judgeAfterChangeOfCounters(0, 1, 0), { outcome: ONWARD_RELAY_REPEATER_DID_NOT_SEND, repeatCount: 0 });
assert.deepEqual(judgeAfterChangeOfCounters(2, 5, 3), { outcome: ONWARD_RELAY_UNCLEAR, repeatCount: 3 });
assert.deepEqual(judgeAfterChangeOfCounters(-90, -150, -40), { outcome: ONWARD_RELAY_CHECK_FAILED, repeatCount: 0 });
assert.deepEqual(judgeOnwardRelayFromCounters({ sentFlood: 100, receivedFlood: 200, floodDuplicates: 65535 }, { sentFlood: 101, receivedFlood: 203, floodDuplicates: 65535 }), { outcome: ONWARD_RELAY_COUNTER_IS_FULL, repeatCount: 0 });
assert.deepEqual(readFloodPacketCountersFromRepeaterStatus({ floodPacketsSent: 7, floodPacketsReceived: 9, floodDuplicates: 2, directPacketsSent: 1 }), { sentFlood: 7, receivedFlood: 9, floodDuplicates: 2 });

console.log('onward relay judgement: all checks passed');
