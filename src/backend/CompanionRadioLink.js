import { EventEmitter } from 'node:events';
import { Constants, NodeJSSerialConnection, TCPConnection } from '@liamcottle/meshcore.js';
import { buildNeighbourListRequest, parseNeighbourList, parseRepeaterStatus, parseSensorReadings } from './repeater-answer-parsing.js';
import { buildNodeDiscoveryRequestFrame, buildTracePathCommandFrame, readNodeDiscoveryAnswer, readTraceReturnFrameBody } from './trace-and-discovery-frames.js';

export const CONNECTION_KIND_SERIAL = 'serial';
export const CONNECTION_KIND_TCP = 'tcp';

const SUPPORTED_COMPANION_PROTOCOL_VERSION = 3;
const RESPONSE_TIMEOUT_MS = 8000;
const RECONNECT_DELAY_MS = 5000;
const CONTACT_REFRESH_DELAY_MS = 1500;
const COORDINATE_SCALE = 1e6;
const DIRECT_ROUTE_PATH_LENGTH = 0xff;
const NO_KNOWN_ROUTE_PATH_LENGTH = -1;
const NO_KNOWN_ROUTE_PATH_LENGTH_BYTE = 0xff;
const CONTACT_ROUTE_FIELD_BYTE_COUNT = 64;
const NO_CONTACT_FLAGS = 0;
const NO_ADVERT_HEARD_TIMESTAMP = 0;
const CHANNEL_NAME_MAXIMUM_BYTES = 31;
const COMMAND_CODE_SET_HOP_ID_SIZE = 61;
const KILOHERTZ_PER_MEGAHERTZ = 1000;
const HERTZ_PER_KILOHERTZ = 1000;
const RADIO_ERROR_CODE_CONTACT_NOT_FOUND = 2;
const EXTRA_WAIT_FOR_REMOTE_ANSWER_MS = 2000;
const REMOTE_KEY_PREFIX_HEX_LENGTH = 12;
const LOGIN_PERMISSION_ADMIN = 1;
const NEIGHBOUR_KEY_PREFIX_BYTE_COUNT = 4;
const MAXIMUM_NEIGHBOURS_IN_ONE_ANSWER = 14;
const FIRST_SEND_ATTEMPT = 0;

const toHex = (bytes) => Buffer.from(bytes).toString('hex');
const readTextUntilNul = (text) => String(text ?? '').split('\u0000')[0].trim();

function rejectAfterTimeout(promise, description) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`The radio did not answer in time: ${description}`)), RESPONSE_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// A remote node gave no answer in the time that the radio estimated. The node is out of range, or it refused the request.
export class RemoteNodeDidNotAnswerError extends Error {}

// The link to one companion radio. It keeps the connection open, reads the radio data, and reports what the radio
// receives. The radio accepts one request at a time, so each request waits for the request before it.
export class CompanionRadioLink extends EventEmitter {
  constructor() {
    super();
    this.connection = null;
    this.connectionSettings = null;
    this.isConnected = false;
    this.shouldStayConnected = false;
    this.pendingRadioRequest = Promise.resolve();
    this.pendingRemoteNodeRequest = Promise.resolve();
    this.reconnectTimer = null;
    this.contactRefreshTimer = null;
    this.isSyncingWaitingMessages = false;
    this.hasMoreWaitingMessages = false;
  }

  // ---- Connection ----

  connectAndStayConnected(connectionSettings) {
    this.disconnect();
    this.connectionSettings = connectionSettings;
    this.shouldStayConnected = true;
    this.openConnection();
  }

  disconnect() {
    this.shouldStayConnected = false;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.contactRefreshTimer);
    const connection = this.connection;
    this.connection = null;
    if (connection) Promise.resolve(connection.close()).catch(() => {});
    this.markDisconnected();
  }

  openConnection() {
    const settings = this.connectionSettings;
    if (!settings) return;
    const connection = settings.kind === CONNECTION_KIND_TCP ? new TCPConnection(settings.host, settings.port) : new NodeJSSerialConnection(settings.serialPortPath);
    this.connection = connection;
    connection.on('connected', () => {
      if (this.connection === connection) this.readRadioDataAfterConnect().catch((error) => this.closeFailedConnectionAndScheduleReconnect(connection, error));
    });
    connection.on('disconnected', () => this.closeFailedConnectionAndScheduleReconnect(connection, new Error('The connection closed')));
    connection.on(Constants.PushCodes.MsgWaiting, () => this.syncWaitingMessages());
    connection.on(Constants.PushCodes.LogRxData, (received) => this.emit('received-packet', { rawPacketBytes: received.raw, snr: received.lastSnr, rssi: received.lastRssi }));
    connection.on(Constants.PushCodes.SendConfirmed, (confirmation) => this.emit('send-confirmed', { acknowledgementCode: confirmation.ackCode, roundTripMs: confirmation.roundTrip }));
    connection.on(Constants.PushCodes.ControlData, (controlData) => this.emitNodeDiscoveryAnswer(controlData));
    // The library reads a returned trace with hop IDs of 1 byte only. This reader follows the size that the frame gives.
    connection.onTraceDataPush = (frameBodyReader) => this.passReturnedTraceToListeners(connection, frameBodyReader.readRemainingBytes());
    for (const contactPushCode of [Constants.PushCodes.Advert, Constants.PushCodes.NewAdvert, Constants.PushCodes.PathUpdated]) connection.on(contactPushCode, () => this.scheduleContactRefresh());
    Promise.resolve(connection.connect()).catch((error) => this.closeFailedConnectionAndScheduleReconnect(connection, error));
    // A serial port that does not open gives no event, so a silent connection counts as a failure.
    setTimeout(() => {
      if (this.connection === connection && !this.isConnected) this.closeFailedConnectionAndScheduleReconnect(connection, new Error('No companion radio answered'));
    }, RESPONSE_TIMEOUT_MS * 2);
  }

  closeFailedConnectionAndScheduleReconnect(connection, error) {
    if (this.connection !== connection) return;
    this.connection = null;
    Promise.resolve(connection.close()).catch(() => {});
    this.markDisconnected(error?.message ?? String(error));
    if (!this.shouldStayConnected) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.openConnection(), RECONNECT_DELAY_MS);
  }

  markDisconnected(reason = null) {
    const wasConnected = this.isConnected;
    this.isConnected = false;
    this.pendingRadioRequest = Promise.resolve();
    if (wasConnected || reason) this.emit('disconnected', { reason });
  }

  async readCompanionDescription(connection) {
    const selfInfo = await rejectAfterTimeout(connection.getSelfInfo(RESPONSE_TIMEOUT_MS), 'self information');
    const deviceInfo = await rejectAfterTimeout(connection.deviceQuery(SUPPORTED_COMPANION_PROTOCOL_VERSION), 'device information').catch(() => null);
    return this.buildCompanionDescription(selfInfo, deviceInfo);
  }

  async readRadioDataAfterConnect() {
    const companion = await this.readCompanionDescription(this.connection);
    this.isConnected = true;
    this.emit('connected', { companion });
    await this.reloadContacts();
    await this.reloadChannels();
    await this.syncWaitingMessages();
  }

  buildCompanionDescription(selfInfo, deviceInfo) {
    const [deviceModel = '', firmwareName = ''] = String(deviceInfo?.manufacturerModel ?? '').split('\u0000').map((part) => part.trim()).filter(Boolean);
    const advertisesPosition = selfInfo.advLat !== 0 || selfInfo.advLon !== 0;
    return {
      publicKey: toHex(selfInfo.publicKey),
      name: readTextUntilNul(selfInfo.name),
      frequencyMhz: selfInfo.radioFreq / 1000,
      bandwidthKhz: selfInfo.radioBw / 1000,
      spreadingFactor: selfInfo.radioSf,
      codingRate: selfInfo.radioCr,
      transmitPowerDbm: selfInfo.txPower,
      advertisedLatitude: advertisesPosition ? selfInfo.advLat / COORDINATE_SCALE : null,
      advertisedLongitude: advertisesPosition ? selfInfo.advLon / COORDINATE_SCALE : null,
      deviceModel,
      firmwareName: firmwareName || readTextUntilNul(deviceInfo?.firmware_build_date),
    };
  }

  // ---- Requests ----

  runRadioRequest(description, sendRequest) {
    const runRequest = async () => {
      if (!this.connection || !this.isConnected) throw new Error('The companion radio is not connected');
      return rejectAfterTimeout(sendRequest(this.connection), description);
    };
    const result = this.pendingRadioRequest.then(runRequest, runRequest);
    this.pendingRadioRequest = result.catch(() => {});
    return result;
  }

  scheduleContactRefresh() {
    clearTimeout(this.contactRefreshTimer);
    this.contactRefreshTimer = setTimeout(() => this.reloadContacts().catch(() => {}), CONTACT_REFRESH_DELAY_MS);
  }

  async reloadContacts() {
    const radioContacts = await this.runRadioRequest('contact list', (connection) => connection.getContacts());
    this.emit('contacts', {
      contacts: radioContacts.map((contact) => {
        const hasKnownRoute = contact.outPathLen !== NO_KNOWN_ROUTE_PATH_LENGTH && contact.outPathLen !== DIRECT_ROUTE_PATH_LENGTH;
        const hopIdByteCount = hasKnownRoute ? ((contact.outPathLen & 0xff) >> 6) + 1 : 1;
        const hopCount = hasKnownRoute ? contact.outPathLen & 63 : contact.outPathLen === NO_KNOWN_ROUTE_PATH_LENGTH ? -1 : 0;
        const hasPosition = contact.advLat !== 0 || contact.advLon !== 0;
        return {
          publicKey: toHex(contact.publicKey),
          name: readTextUntilNul(contact.advName),
          type: contact.type,
          latitude: hasPosition ? contact.advLat / COORDINATE_SCALE : null,
          longitude: hasPosition ? contact.advLon / COORDINATE_SCALE : null,
          lastAdvertSeconds: contact.lastAdvert,
          routeHopCount: hopCount,
          routeHopIdByteCount: hopIdByteCount,
          routeHopIdsHex: hopCount > 0 ? toHex(Buffer.from(contact.outPath).subarray(0, hopCount * hopIdByteCount)) : '',
        };
      }),
    });
  }

  async reloadChannels() {
    const radioChannels = await this.runRadioRequest('channel list', (connection) => connection.getChannels());
    // The keys stay in this process. The decoder needs them; the user interface does not.
    this.emit('channels', { channels: radioChannels.map((channel) => ({ channelIndex: channel.channelIdx, name: readTextUntilNul(channel.name), secret: channel.secret })) });
  }

  async syncWaitingMessages() {
    if (this.isSyncingWaitingMessages) {
      this.hasMoreWaitingMessages = true;
      return;
    }
    this.isSyncingWaitingMessages = true;
    try {
      do {
        this.hasMoreWaitingMessages = false;
        for (;;) {
          const waiting = await this.runRadioRequest('next waiting message', (connection) => connection.syncNextMessage());
          if (!waiting) break;
          if (waiting.channelMessage) this.emitChannelMessage(waiting.channelMessage);
          else if (waiting.contactMessage) this.emitDirectMessage(waiting.contactMessage);
        }
      } while (this.hasMoreWaitingMessages);
    } catch (error) {
      this.emit('request-failed', { description: 'message sync', reason: error?.message ?? String(error) });
    } finally {
      this.isSyncingWaitingMessages = false;
    }
  }

  emitChannelMessage(radioMessage) {
    this.emit('channel-message', {
      channelIndex: radioMessage.channelIdx,
      hopCount: radioMessage.pathLen === DIRECT_ROUTE_PATH_LENGTH ? 0 : radioMessage.pathLen & 63,
      senderTimestamp: radioMessage.senderTimestamp,
      packetText: radioMessage.text,
      snr: radioMessage.snr,
    });
  }

  emitNodeDiscoveryAnswer(controlData) {
    const discoveryAnswer = readNodeDiscoveryAnswer(controlData.payload);
    if (discoveryAnswer) this.emit('node-discovery-answer', { ...discoveryAnswer, snrOfNodeAtRadioDb: controlData.lastSnr, rssiOfNodeAtRadioDbm: controlData.lastRssi });
  }

  passReturnedTraceToListeners(connection, frameBodyBytes) {
    let returnedTrace;
    try {
      returnedTrace = readTraceReturnFrameBody(frameBodyBytes);
    } catch {
      return;
    }
    connection.emit(Constants.PushCodes.TraceData, returnedTrace);
  }

  emitDirectMessage(radioMessage) {
    // The answer of a repeater to a command is not a chat message. The request that sent the command takes it from the connection.
    if (radioMessage.txtType === Constants.TxtTypes.CliData) return;
    this.emit('direct-message', {
      senderPublicKeyPrefix: toHex(radioMessage.pubKeyPrefix),
      hopCount: radioMessage.pathLen === DIRECT_ROUTE_PATH_LENGTH ? 0 : radioMessage.pathLen & 63,
      senderTimestamp: radioMessage.senderTimestamp,
      text: radioMessage.text,
      snr: radioMessage.snr,
    });
  }

  // ---- Commands ----

  // The caller gives the timestamp, because the copies that repeaters relay carry it. It identifies the message.
  sendChannelMessage(channelIndex, senderTimestamp, text) {
    return this.runRadioRequest('send channel message', (connection) => new Promise((resolve, reject) => {
      const stopListening = () => {
        connection.off(Constants.ResponseCodes.Ok, resolveOnOkAnswer);
        connection.off(Constants.ResponseCodes.Err, rejectOnErrorAnswer);
      };
      const resolveOnOkAnswer = () => { stopListening(); resolve(); };
      const rejectOnErrorAnswer = () => { stopListening(); reject(new Error('The radio refused the message')); };
      connection.once(Constants.ResponseCodes.Ok, resolveOnOkAnswer);
      connection.once(Constants.ResponseCodes.Err, rejectOnErrorAnswer);
      connection.sendCommandSendChannelTxtMsg(Constants.TxtTypes.Plain, channelIndex, senderTimestamp, text).catch((error) => { stopListening(); reject(error); });
    }));
  }

  async sendDirectMessage(recipientPublicKeyHex, text) {
    const sent = await this.runRadioRequest('send direct message', (connection) => connection.sendTextMessage(Buffer.from(recipientPublicKeyHex, 'hex'), text, Constants.TxtTypes.Plain)
      .catch(() => { throw new Error('The radio refused the message'); }));
    return { expectedAcknowledgementCode: sent.expectedAckCrc, estimatedTimeoutMs: sent.estTimeout };
  }

  async setChannel(channelIndex, name, secretBytes) {
    if (Buffer.byteLength(name, 'utf8') > CHANNEL_NAME_MAXIMUM_BYTES) throw new Error(`A channel name has ${CHANNEL_NAME_MAXIMUM_BYTES} bytes at most`);
    await this.runRadioRequest('set channel', (connection) => connection.setChannel(channelIndex, name, secretBytes).catch(() => { throw new Error('The radio refused the channel'); }));
    await this.reloadChannels();
  }

  // ---- Setup of a radio ----

  runCommandThatAnswersOkOrError(description, sendCommand) {
    return this.runRadioRequest(description, (connection) => new Promise((resolve, reject) => {
      const stopListening = () => {
        connection.off(Constants.ResponseCodes.Ok, resolveOnOkAnswer);
        connection.off(Constants.ResponseCodes.Err, rejectOnErrorAnswer);
      };
      const resolveOnOkAnswer = () => { stopListening(); resolve(); };
      const rejectOnErrorAnswer = () => { stopListening(); reject(new Error(`The radio refused: ${description}`)); };
      connection.once(Constants.ResponseCodes.Ok, resolveOnOkAnswer);
      connection.once(Constants.ResponseCodes.Err, rejectOnErrorAnswer);
      Promise.resolve(sendCommand(connection)).catch((error) => { stopListening(); reject(error); });
    }));
  }

  async reloadCompanionDescription() {
    const companion = await this.runRadioRequest('self information', (connection) => this.readCompanionDescription(connection));
    this.emit('companion-changed', { companion });
  }

  async setAdvertisedName(name) {
    await this.runCommandThatAnswersOkOrError('set name', (connection) => connection.sendCommandSetAdvertName(name));
    await this.reloadCompanionDescription();
  }

  setRadioParameters({ frequencyMhz, bandwidthKhz, spreadingFactor, codingRate }) {
    return this.runCommandThatAnswersOkOrError('set radio settings', (connection) => connection.sendCommandSetRadioParams(Math.round(frequencyMhz * KILOHERTZ_PER_MEGAHERTZ), Math.round(bandwidthKhz * HERTZ_PER_KILOHERTZ), spreadingFactor, codingRate));
  }

  // The firmware stores the size as the number of bytes minus one.
  setHopIdByteCount(hopIdByteCount) {
    return this.runCommandThatAnswersOkOrError('set hop ID size', (connection) => connection.sendToRadioFrame(new Uint8Array([COMMAND_CODE_SET_HOP_ID_SIZE, 0, hopIdByteCount - 1])));
  }

  setClockToComputerTime() {
    return this.runCommandThatAnswersOkOrError('set clock', (connection) => connection.sendCommandSetDeviceTime(Math.floor(Date.now() / 1000)));
  }

  // Without relay, only the nodes in direct range hear the advert.
  sendAdvertToMesh({ shouldRelayThroughRepeaters = true } = {}) {
    const advertType = shouldRelayThroughRepeaters ? Constants.SelfAdvertTypes.Flood : Constants.SelfAdvertTypes.ZeroHop;
    return this.runCommandThatAnswersOkOrError('send advert', (connection) => connection.sendCommandSendSelfAdvert(advertType));
  }

  // The radio restarts and the connection closes. The link then connects again by itself.
  restartRadio() {
    return this.runRadioRequest('restart', (connection) => connection.sendCommandReboot()).catch(() => {});
  }

  // ---- Contacts ----

  // The radio checks the signature of the advert packet, then saves its sender as a contact.
  importContactFromAdvertPacket(advertPacketBytes) {
    return this.runCommandThatAnswersOkOrError('import contact', (connection) => connection.sendCommandImportContact(advertPacketBytes));
  }

  // The radio overwrites a contact that has the same key, also its route. So the caller gives only a key that is not a contact.
  addContactWithoutKnownRoute({ publicKeyHex, name, nodeType }) {
    return this.runCommandThatAnswersOkOrError('add contact', (connection) => connection.sendCommandAddUpdateContact(
      Buffer.from(publicKeyHex, 'hex'), nodeType, NO_CONTACT_FLAGS, NO_KNOWN_ROUTE_PATH_LENGTH_BYTE, Buffer.alloc(CONTACT_ROUTE_FIELD_BYTE_COUNT), name, NO_ADVERT_HEARD_TIMESTAMP, 0, 0,
    ));
  }

  async deleteChannel(channelIndex) {
    await this.runRadioRequest('delete channel', (connection) => connection.deleteChannel(channelIndex).catch(() => { throw new Error('The radio refused to delete the channel'); }));
    await this.reloadChannels();
  }

  // ---- Requests to a remote node ----

  sendCommandAndWaitForSentAnswer(connection, description, sendCommand) {
    return new Promise((resolve, reject) => {
      const stopListening = () => {
        connection.off(Constants.ResponseCodes.Sent, resolveOnSentAnswer);
        connection.off(Constants.ResponseCodes.Err, rejectOnErrorAnswer);
      };
      const resolveOnSentAnswer = (sentAnswer) => { stopListening(); resolve(sentAnswer); };
      const rejectOnErrorAnswer = (errorAnswer) => {
        stopListening();
        reject(new Error(errorAnswer?.errCode === RADIO_ERROR_CODE_CONTACT_NOT_FOUND ? 'The radio does not have this node as a contact' : `The radio refused: ${description}`));
      };
      connection.once(Constants.ResponseCodes.Sent, resolveOnSentAnswer);
      connection.once(Constants.ResponseCodes.Err, rejectOnErrorAnswer);
      Promise.resolve(sendCommand(connection)).catch((error) => { stopListening(); reject(error); });
    });
  }

  // The radio keeps one request to a remote node at a time, and a new request cancels the request before it.
  // So each request waits for the answer to the request before it. Other radio requests continue during the wait.
  requestAnswerFromRemoteNode({ description, sendRequestCommand, answerEventCode, isAnswerToRequest }) {
    const sendRequestAndWaitForAnswer = async () => {
      const connection = this.connection;
      if (!connection || !this.isConnected) throw new Error('The companion radio is not connected');
      // The answer can arrive in the same data block as the "sent" answer. So the link listens before it sends.
      const answersBeforeSentAnswer = [];
      let receiveAnswer = (answer) => answersBeforeSentAnswer.push(answer);
      const passAnswerToReceiver = (answer) => receiveAnswer(answer);
      let noAnswerTimer = null;
      connection.on(answerEventCode, passAnswerToReceiver);
      try {
        const sentAnswer = await this.runRadioRequest(description, (connectionAtSendTime) => {
          if (connectionAtSendTime !== connection) throw new Error('The connection to the radio changed');
          return this.sendCommandAndWaitForSentAnswer(connection, description, sendRequestCommand);
        });
        return await new Promise((resolve, reject) => {
          noAnswerTimer = setTimeout(() => reject(new RemoteNodeDidNotAnswerError(`No answer came: ${description}`)), sentAnswer.estTimeout + EXTRA_WAIT_FOR_REMOTE_ANSWER_MS);
          receiveAnswer = (answer) => { if (isAnswerToRequest(answer, sentAnswer)) resolve(answer); };
          answersBeforeSentAnswer.forEach(receiveAnswer);
        });
      } finally {
        clearTimeout(noAnswerTimer);
        connection.off(answerEventCode, passAnswerToReceiver);
      }
    };
    const answer = this.pendingRemoteNodeRequest.then(sendRequestAndWaitForAnswer, sendRequestAndWaitForAnswer);
    this.pendingRemoteNodeRequest = answer.catch(() => {});
    return answer;
  }

  // A repeater gives no answer to a wrong password. The request then ends with RemoteNodeDidNotAnswerError.
  async logInToRemoteNode(publicKeyHex, password) {
    const publicKey = Buffer.from(publicKeyHex, 'hex');
    const loginAnswer = await this.requestAnswerFromRemoteNode({
      description: 'log in to the repeater',
      sendRequestCommand: (connection) => connection.sendCommandSendLogin(publicKey, password),
      answerEventCode: Constants.PushCodes.LoginSuccess,
      isAnswerToRequest: (answer) => toHex(answer.pubKeyPrefix) === publicKeyHex.slice(0, REMOTE_KEY_PREFIX_HEX_LENGTH),
    });
    // The first byte of the answer holds the permission level. The library names it "reserved".
    return { hasAdminRights: loginAnswer.reserved === LOGIN_PERMISSION_ADMIN };
  }

  async readRemoteNodeStatus(publicKeyHex) {
    const publicKey = Buffer.from(publicKeyHex, 'hex');
    const statusAnswer = await this.requestAnswerFromRemoteNode({
      description: 'status of the repeater',
      sendRequestCommand: (connection) => connection.sendCommandSendStatusReq(publicKey),
      answerEventCode: Constants.PushCodes.StatusResponse,
      isAnswerToRequest: (answer) => toHex(answer.pubKeyPrefix) === publicKeyHex.slice(0, REMOTE_KEY_PREFIX_HEX_LENGTH),
    });
    return parseRepeaterStatus(statusAnswer.statusData);
  }

  async readRemoteNodeSensorReadings(publicKeyHex) {
    const publicKey = Buffer.from(publicKeyHex, 'hex');
    const telemetryAnswer = await this.requestAnswerFromRemoteNode({
      description: 'sensor readings of the repeater',
      sendRequestCommand: (connection) => connection.sendCommandSendTelemetryReq(publicKey),
      answerEventCode: Constants.PushCodes.TelemetryResponse,
      isAnswerToRequest: (answer) => toHex(answer.pubKeyPrefix) === publicKeyHex.slice(0, REMOTE_KEY_PREFIX_HEX_LENGTH),
    });
    return parseSensorReadings(telemetryAnswer.lppSensorData);
  }

  // One answer holds the neighbours that the repeater heard last. The answer also gives the total count.
  async readRemoteNodeNeighbours(publicKeyHex) {
    const publicKey = Buffer.from(publicKeyHex, 'hex');
    const request = buildNeighbourListRequest({ maximumNeighbourCount: MAXIMUM_NEIGHBOURS_IN_ONE_ANSWER, keyPrefixByteCount: NEIGHBOUR_KEY_PREFIX_BYTE_COUNT });
    const neighbourAnswer = await this.requestAnswerFromRemoteNode({
      description: 'neighbours of the repeater',
      sendRequestCommand: (connection) => connection.sendCommandSendBinaryReq(publicKey, request),
      answerEventCode: Constants.PushCodes.BinaryResponse,
      isAnswerToRequest: (answer, sentAnswer) => answer.tag === sentAnswer.expectedAckCrc,
    });
    return parseNeighbourList({ answerBytes: neighbourAnswer.responseData, keyPrefixByteCount: NEIGHBOUR_KEY_PREFIX_BYTE_COUNT, answerReceivedAtMs: Date.now() });
  }

  // A repeater runs a command only for a radio that logged in as admin. It gives no answer to a different radio.
  // The answer arrives as a message of the repeater, in the sync of the waiting messages.
  async runCommandLineOnRemoteNode(publicKeyHex, commandLineText) {
    const publicKey = Buffer.from(publicKeyHex, 'hex');
    const answerMessage = await this.requestAnswerFromRemoteNode({
      description: 'command for the repeater',
      sendRequestCommand: (connection) => connection.sendCommandSendTxtMsg(Constants.TxtTypes.CliData, FIRST_SEND_ATTEMPT, Math.floor(Date.now() / 1000), publicKey, commandLineText),
      answerEventCode: Constants.ResponseCodes.ContactMsgRecv,
      isAnswerToRequest: (message) => message.txtType === Constants.TxtTypes.CliData && toHex(message.pubKeyPrefix) === publicKeyHex.slice(0, REMOTE_KEY_PREFIX_HEX_LENGTH),
    });
    return { answerText: readTextUntilNul(answerMessage.text) };
  }

  // ---- Link measurements ----

  // The packet goes from relay to relay along the hop IDs. The last relay must be in direct range of the radio,
  // because the radio must hear the packet to get it back. A lost packet ends with RemoteNodeDidNotAnswerError.
  sendTracePacketAndWaitForReturn({ tag, hopIdsHex, hopIdByteCount }) {
    const commandFrame = buildTracePathCommandFrame({ tag, hopIdsHex, hopIdByteCount });
    return this.requestAnswerFromRemoteNode({
      description: 'trace packet',
      sendRequestCommand: (connection) => connection.sendToRadioFrame(commandFrame),
      answerEventCode: Constants.PushCodes.TraceData,
      isAnswerToRequest: (returnedTrace) => returnedTrace.tag === tag,
    });
  }

  // Each answer arrives as a "node-discovery-answer" event with the same tag.
  sendNodeDiscoveryRequestToDirectRange({ tag }) {
    return this.runCommandThatAnswersOkOrError('search for nodes in range', (connection) => connection.sendToRadioFrame(buildNodeDiscoveryRequestFrame({ tag })));
  }
}
