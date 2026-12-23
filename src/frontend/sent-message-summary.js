import { DELIVERY_STATE_DELIVERED, DELIVERY_STATE_FAILED, DELIVERY_STATE_HEARD_BY_REPEATERS, DELIVERY_STATE_SENDING } from './ConversationList.js';

export const ONWARD_RELAY_CHECK_RUNNING = 'running';
export const ONWARD_RELAY_HEARD = 'heard';
export const ONWARD_RELAY_NOT_HEARD = 'not-heard';
export const ONWARD_RELAY_UNCLEAR = 'unclear';
export const ONWARD_RELAY_REPEATER_DID_NOT_SEND = 'repeater-did-not-send';
export const ONWARD_RELAY_CHECK_FAILED = 'check-failed';
export const ONWARD_RELAY_COUNTER_IS_FULL = 'counter-is-full';

const ONWARD_RELAY_OUTCOMES_WITH_CLEAR_RESULT = [ONWARD_RELAY_HEARD, ONWARD_RELAY_NOT_HEARD, ONWARD_RELAY_REPEATER_DID_NOT_SEND];

const listSentMessagesSince = (messages, oldestTimestampMs) => messages.filter((message) => message.isOutgoing && message.timestampMs >= oldestTimestampMs);

// The summary leaves out a check with no clear result.
export function summarizeOnwardRelayOfSentMessages(messages, lookbackMs) {
  const summary = { checkedCount: 0, relayedCount: 0 };
  for (const message of listSentMessagesSince(messages, Date.now() - lookbackMs)) {
    const outcome = message.onwardRelay?.outcome;
    if (!ONWARD_RELAY_OUTCOMES_WITH_CLEAR_RESULT.includes(outcome)) continue;
    summary.checkedCount += 1;
    if (outcome === ONWARD_RELAY_HEARD) summary.relayedCount += 1;
  }
  return summary;
}

// A channel message counts as confirmed when the radio heard a repeater relay it. A direct message counts as
// confirmed when the recipient acknowledged it.
export function summarizeConfirmationOfSentMessages(messages, lookbackMs) {
  const summary = { sentCount: 0, confirmedCount: 0 };
  for (const message of listSentMessagesSince(messages, Date.now() - lookbackMs)) {
    if (message.deliveryState === DELIVERY_STATE_FAILED || message.deliveryState === DELIVERY_STATE_SENDING) continue;
    summary.sentCount += 1;
    if (message.deliveryState === DELIVERY_STATE_HEARD_BY_REPEATERS || message.deliveryState === DELIVERY_STATE_DELIVERED) summary.confirmedCount += 1;
  }
  return summary;
}
