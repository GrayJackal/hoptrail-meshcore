import { randomInt } from 'node:crypto';
import { readJsonFileOrFallback, writeJsonFileThroughTemporaryFile } from './json-file.js';

const DISCOVERY_REQUEST_COUNT = 2;
const WAIT_FOR_DISCOVERY_ANSWERS_MS = 7000;
const HIGHEST_DISCOVERY_TAG = 0x7fffffff;
const RADIO_REFUSED_ERROR_PATTERN = /^The radio refused/;

const waitMilliseconds = (milliseconds) => new Promise((resolve) => { setTimeout(resolve, milliseconds); });

// A discovery request goes to the nodes in direct range of the radio only; no repeater relays it. Each repeater
// that hears it answers with the SNR at which it received the request. So one search tells which repeaters hear
// the radio, and how well. A repeater whose answer the radio does not hear is not in the result.
export class RadioRangeSearch {
  constructor({ radioLink, readConnectedRadioPublicKey, resultFilePath, reportChangedState }) {
    this.radioLink = radioLink;
    this.readConnectedRadioPublicKey = readConnectedRadioPublicKey;
    this.resultFilePath = resultFilePath;
    this.reportChangedState = reportChangedState;
    this.isSearching = false;
    this.problem = null;
    this.resultOfLastSearch = null;
  }

  loadResultFromFile() {
    this.resultOfLastSearch = readJsonFileOrFallback(this.resultFilePath, null);
  }

  // Each radio has its own range, so the result shows only for the radio that made the search.
  buildStateForUserInterface() {
    const resultIsOfConnectedRadio = Boolean(this.resultOfLastSearch) && this.resultOfLastSearch.radioPublicKey === this.readConnectedRadioPublicKey();
    return { isSearching: this.isSearching, problem: this.problem, resultOfLastSearch: resultIsOfConnectedRadio ? this.resultOfLastSearch : null };
  }

  sendStateToUserInterface() {
    this.reportChangedState(this.buildStateForUserInterface());
  }

  async findNodesInDirectRangeOfRadio() {
    const radioPublicKey = this.readConnectedRadioPublicKey();
    if (this.isSearching || !radioPublicKey) return;
    const tagsOfThisSearch = new Set();
    const answerByNodePublicKey = new Map();
    const keepAnswerOfThisSearch = (discoveryAnswer) => {
      if (!tagsOfThisSearch.has(discoveryAnswer.tag)) return;
      answerByNodePublicKey.set(discoveryAnswer.publicKey, {
        publicKey: discoveryAnswer.publicKey,
        nodeType: discoveryAnswer.nodeType,
        snrOfRadioAtNodeDb: discoveryAnswer.snrOfRadioAtNodeDb,
        snrOfNodeAtRadioDb: discoveryAnswer.snrOfNodeAtRadioDb,
        rssiOfNodeAtRadioDbm: discoveryAnswer.rssiOfNodeAtRadioDbm,
      });
    };
    this.isSearching = true;
    this.problem = null;
    this.sendStateToUserInterface();
    this.radioLink.on('node-discovery-answer', keepAnswerOfThisSearch);
    try {
      // One request can get no answer from a repeater, because the answers of the repeaters can collide.
      for (let requestNumber = 0; requestNumber < DISCOVERY_REQUEST_COUNT; requestNumber += 1) {
        const tag = randomInt(1, HIGHEST_DISCOVERY_TAG);
        tagsOfThisSearch.add(tag);
        await this.radioLink.sendNodeDiscoveryRequestToDirectRange({ tag });
        await waitMilliseconds(WAIT_FOR_DISCOVERY_ANSWERS_MS);
      }
      this.resultOfLastSearch = { radioPublicKey, searchedAtMs: Date.now(), nodes: [...answerByNodePublicKey.values()].sort((first, second) => second.snrOfRadioAtNodeDb - first.snrOfRadioAtNodeDb) };
      try {
        writeJsonFileThroughTemporaryFile(this.resultFilePath, this.resultOfLastSearch);
      } catch {
        // The result stays in memory when the file cannot be written.
      }
    } catch (error) {
      const errorText = error?.message ?? String(error);
      this.problem = RADIO_REFUSED_ERROR_PATTERN.test(errorText) ? 'The firmware of the radio has no search for nodes in range' : errorText;
    }
    this.radioLink.off('node-discovery-answer', keepAnswerOfThisSearch);
    this.isSearching = false;
    this.sendStateToUserInterface();
  }
}
