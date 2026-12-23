import { ONWARD_RELAY_CHECK_FAILED, ONWARD_RELAY_CHECK_RUNNING, judgeOnwardRelayFromCounters, readFloodPacketCountersFromRepeaterStatus } from './onward-relay-judgement.js';

const MAXIMUM_WAIT_FOR_COPY_FROM_REPEATER_MS = 15000;
const COPY_FROM_REPEATER_POLL_INTERVAL_MS = 500;
const WAIT_FOR_REPEATS_BY_NEIGHBOURS_MS = 8000;
const PAUSE_AFTER_SILENT_REPEATER_MS = 10 * 60 * 1000;

const waitMilliseconds = (milliseconds) => new Promise((resolve) => { setTimeout(resolve, milliseconds); });

// "Sent" tells only that the radio transmitted a channel message. This check reads the packet counters of the
// repeater of the user before the send and after it. The repeater counts each repeat that it hears, so the
// counters tell if a neighbour of the repeater sent the message on. Each check sends two status requests.
export class OnwardRelayCheck {
  constructor({ readRepeaterStatus, findMessageById, saveCheckStateInMessage }) {
    this.readRepeaterStatus = readRepeaterStatus;
    this.findMessageById = findMessageById;
    this.saveCheckStateInMessage = saveCheckStateInMessage;
    this.messageIdWithRunningCheck = null;
    this.noCheckBeforeMs = 0;
  }

  // Two checks at the same time cannot tell their packets apart. So only one message has a check at a time.
  // The send waits for the counters. So after a silent repeater, the checks pause for some minutes.
  async readCountersBeforeSendOfMessage(messageId) {
    if (this.messageIdWithRunningCheck !== null || Date.now() < this.noCheckBeforeMs) return null;
    this.messageIdWithRunningCheck = messageId;
    try {
      return readFloodPacketCountersFromRepeaterStatus(await this.readRepeaterStatus());
    } catch {
      this.messageIdWithRunningCheck = null;
      this.noCheckBeforeMs = Date.now() + PAUSE_AFTER_SILENT_REPEATER_MS;
      return null;
    }
  }

  stopCheckOfMessageThatWasNotSent(messageId) {
    if (this.messageIdWithRunningCheck === messageId) this.messageIdWithRunningCheck = null;
  }

  async checkOnwardRelayAfterSendOfMessage(messageId, countersBeforeSend) {
    this.saveCheckStateInMessage(messageId, { outcome: ONWARD_RELAY_CHECK_RUNNING, repeatCount: 0 });
    // The neighbours repeat the message only after the repeater sends it.
    const sentAtMs = Date.now();
    while (!(this.findMessageById(messageId)?.repeaterCount > 0) && Date.now() - sentAtMs < MAXIMUM_WAIT_FOR_COPY_FROM_REPEATER_MS) await waitMilliseconds(COPY_FROM_REPEATER_POLL_INTERVAL_MS);
    await waitMilliseconds(WAIT_FOR_REPEATS_BY_NEIGHBOURS_MS);
    let onwardRelay;
    try {
      onwardRelay = judgeOnwardRelayFromCounters(countersBeforeSend, readFloodPacketCountersFromRepeaterStatus(await this.readRepeaterStatus()));
    } catch {
      onwardRelay = { outcome: ONWARD_RELAY_CHECK_FAILED, repeatCount: 0 };
    }
    this.messageIdWithRunningCheck = null;
    this.saveCheckStateInMessage(messageId, onwardRelay);
  }
}
