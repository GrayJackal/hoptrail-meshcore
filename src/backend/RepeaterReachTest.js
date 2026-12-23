import { randomInt } from 'node:crypto';
import { RemoteNodeDidNotAnswerError } from './CompanionRadioLink.js';
import { readJsonFileOrFallback, writeJsonFileThroughTemporaryFile } from './json-file.js';

const TRACE_COUNT_PER_REACH_TEST = 3;
const HOP_ID_BYTE_COUNT_IN_TRACE = 2;
const HOP_ID_HEX_LENGTH_IN_TRACE = HOP_ID_BYTE_COUNT_IN_TRACE * 2;
const KEY_PREFIX_LENGTH_IN_RESULT = 8;
const PAUSE_BETWEEN_TRACES_MS = 1500;
const HIGHEST_TRACE_TAG = 0x7fffffff;
const REPEATER_HOP_INDEX_ON_WAY_OUT = 0;
const NEIGHBOUR_HOP_INDEX = 1;
const REPEATER_HOP_INDEX_ON_WAY_BACK = 2;

const waitMilliseconds = (milliseconds) => new Promise((resolve) => { setTimeout(resolve, milliseconds); });
const calculateAverageOrNull = (values) => (values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const shortenKeyForResult = (publicKeyOrPrefix) => String(publicKeyOrPrefix).toLowerCase().slice(0, KEY_PREFIX_LENGTH_IN_RESULT);

// A trace packet goes radio, repeater, neighbour, repeater, radio. Each node that relays it adds the SNR at which
// it received the packet. So the answer tells how well the neighbour hears the repeater. A trace that does not
// come back is a lost packet on the way out or on the way back. The radio must be in direct range of the repeater.
export class RepeaterReachTest {
  constructor({ radioLink, packetDecoder, resultFilePath, reportChangedState }) {
    this.radioLink = radioLink;
    this.packetDecoder = packetDecoder;
    this.resultFilePath = resultFilePath;
    this.reportChangedState = reportChangedState;
    this.resultsByRepeaterAndNeighbour = {};
    this.runningTest = null;
  }

  loadResultsFromFile() {
    this.resultsByRepeaterAndNeighbour = readJsonFileOrFallback(this.resultFilePath, {});
  }

  buildStateForUserInterface() {
    return { traceCountPerTest: TRACE_COUNT_PER_REACH_TEST, runningTest: this.runningTest, results: Object.values(this.resultsByRepeaterAndNeighbour) };
  }

  sendStateToUserInterface() {
    this.reportChangedState(this.buildStateForUserInterface());
  }

  isTestRunning() {
    return this.runningTest !== null;
  }

  async testReachFromRepeaterToNeighbour({ repeaterPublicKey, neighbourPublicKeyPrefix }) {
    if (this.runningTest) return;
    const repeaterKey = shortenKeyForResult(repeaterPublicKey);
    const neighbourKey = shortenKeyForResult(neighbourPublicKeyPrefix);
    const repeaterHopId = repeaterKey.slice(0, HOP_ID_HEX_LENGTH_IN_TRACE);
    const neighbourHopId = neighbourKey.slice(0, HOP_ID_HEX_LENGTH_IN_TRACE);
    const result = { repeaterPublicKeyPrefix: repeaterKey, neighbourPublicKeyPrefix: neighbourKey, testedAtMs: Date.now(), sentCount: 0, returnedCount: 0, relayedByRepeaterCount: 0, snrAtNeighbourDb: null, snrBackAtRepeaterDb: null, snrOfRadioAtRepeaterDb: null, errorText: '' };
    const snrValuesAtNeighbour = [];
    const snrValuesBackAtRepeater = [];
    const snrValuesOfRadioAtRepeater = [];
    let tagOfPendingTrace = null;
    let pendingTraceWasRelayed = false;
    // The radio hears the repeater send the packet on to the neighbour. That copy carries the tag and one SNR.
    const noteRelayOfPendingTrace = ({ rawPacketBytes }) => {
      const tracePacket = this.packetDecoder.decodeReceivedPacket(rawPacketBytes)?.tracePacket;
      if (tracePacket && tracePacket.tag === tagOfPendingTrace && tracePacket.passedRelayCount >= 1) pendingTraceWasRelayed = true;
    };

    this.runningTest = { repeaterPublicKeyPrefix: repeaterKey, neighbourPublicKeyPrefix: neighbourKey, traceNumber: 0 };
    this.sendStateToUserInterface();
    this.radioLink.on('received-packet', noteRelayOfPendingTrace);
    try {
      for (let traceNumber = 1; traceNumber <= TRACE_COUNT_PER_REACH_TEST; traceNumber += 1) {
        this.runningTest = { ...this.runningTest, traceNumber };
        this.sendStateToUserInterface();
        tagOfPendingTrace = randomInt(1, HIGHEST_TRACE_TAG);
        pendingTraceWasRelayed = false;
        let returnedTrace = null;
        try {
          returnedTrace = await this.radioLink.sendTracePacketAndWaitForReturn({ tag: tagOfPendingTrace, hopIdsHex: [repeaterHopId, neighbourHopId, repeaterHopId], hopIdByteCount: HOP_ID_BYTE_COUNT_IN_TRACE });
        } catch (error) {
          if (!(error instanceof RemoteNodeDidNotAnswerError)) throw error;
        }
        result.sentCount += 1;
        if (pendingTraceWasRelayed || returnedTrace) result.relayedByRepeaterCount += 1;
        if (returnedTrace) {
          result.returnedCount += 1;
          const snrAtEachHopDb = returnedTrace.snrAtEachHopDb;
          if (Number.isFinite(snrAtEachHopDb[REPEATER_HOP_INDEX_ON_WAY_OUT])) snrValuesOfRadioAtRepeater.push(snrAtEachHopDb[REPEATER_HOP_INDEX_ON_WAY_OUT]);
          if (Number.isFinite(snrAtEachHopDb[NEIGHBOUR_HOP_INDEX])) snrValuesAtNeighbour.push(snrAtEachHopDb[NEIGHBOUR_HOP_INDEX]);
          if (Number.isFinite(snrAtEachHopDb[REPEATER_HOP_INDEX_ON_WAY_BACK])) snrValuesBackAtRepeater.push(snrAtEachHopDb[REPEATER_HOP_INDEX_ON_WAY_BACK]);
        }
        if (traceNumber < TRACE_COUNT_PER_REACH_TEST) await waitMilliseconds(PAUSE_BETWEEN_TRACES_MS);
      }
    } catch (error) {
      result.errorText = error?.message ?? String(error);
    }
    this.radioLink.off('received-packet', noteRelayOfPendingTrace);
    result.snrAtNeighbourDb = calculateAverageOrNull(snrValuesAtNeighbour);
    result.snrBackAtRepeaterDb = calculateAverageOrNull(snrValuesBackAtRepeater);
    result.snrOfRadioAtRepeaterDb = calculateAverageOrNull(snrValuesOfRadioAtRepeater);
    // A test that sent no packet keeps the result of the test before it, with the reason.
    const resultKey = `${repeaterKey}:${neighbourKey}`;
    const resultOfTestBefore = this.resultsByRepeaterAndNeighbour[resultKey];
    this.resultsByRepeaterAndNeighbour[resultKey] = result.sentCount === 0 && resultOfTestBefore ? { ...resultOfTestBefore, errorText: result.errorText } : result;
    try {
      writeJsonFileThroughTemporaryFile(this.resultFilePath, this.resultsByRepeaterAndNeighbour);
    } catch {
      // The results stay in memory when the file cannot be written.
    }
    this.runningTest = null;
    this.sendStateToUserInterface();
  }
}
