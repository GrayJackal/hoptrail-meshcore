export const ONWARD_RELAY_CHECK_RUNNING = 'running';
export const ONWARD_RELAY_HEARD = 'heard';
export const ONWARD_RELAY_NOT_HEARD = 'not-heard';
export const ONWARD_RELAY_UNCLEAR = 'unclear';
export const ONWARD_RELAY_REPEATER_DID_NOT_SEND = 'repeater-did-not-send';
export const ONWARD_RELAY_CHECK_FAILED = 'check-failed';
export const ONWARD_RELAY_COUNTER_IS_FULL = 'counter-is-full';

const HIGHEST_VALUE_OF_DUPLICATE_COUNTER = 0xffff;

export function readFloodPacketCountersFromRepeaterStatus(repeaterStatus) {
  return { sentFlood: repeaterStatus.floodPacketsSent, receivedFlood: repeaterStatus.floodPacketsReceived, floodDuplicates: repeaterStatus.floodDuplicates };
}

// The repeater counts a duplicate when it hears a flood packet again. A message of the radio reaches the
// repeater from the radio first. So a duplicate of that message is a repeat by a neighbour of the repeater.
export function judgeOnwardRelayFromCounters(countersBeforeSend, countersAfterSend) {
  // A new firmware stops the duplicate counter at its highest value. A full counter shows no repeat.
  if (countersAfterSend.floodDuplicates >= HIGHEST_VALUE_OF_DUPLICATE_COUNTER) return { outcome: ONWARD_RELAY_COUNTER_IS_FULL, repeatCount: 0 };
  const sentCount = countersAfterSend.sentFlood - countersBeforeSend.sentFlood;
  const receivedCount = countersAfterSend.receivedFlood - countersBeforeSend.receivedFlood;
  const duplicateCount = countersAfterSend.floodDuplicates - countersBeforeSend.floodDuplicates;
  // The counters start at zero again when the repeater restarts.
  if (sentCount < 0 || receivedCount < 0 || duplicateCount < 0) return { outcome: ONWARD_RELAY_CHECK_FAILED, repeatCount: 0 };
  const newPacketCount = receivedCount - duplicateCount;
  if (newPacketCount < 1 || sentCount < 1) return { outcome: ONWARD_RELAY_REPEATER_DID_NOT_SEND, repeatCount: 0 };
  if (duplicateCount === 0) return { outcome: ONWARD_RELAY_NOT_HEARD, repeatCount: 0 };
  // A second new packet in the same time can be the source of the duplicates.
  if (newPacketCount > 1) return { outcome: ONWARD_RELAY_UNCLEAR, repeatCount: duplicateCount };
  return { outcome: ONWARD_RELAY_HEARD, repeatCount: duplicateCount };
}
