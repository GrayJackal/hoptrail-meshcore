import { createCipheriv, createHash, createHmac } from 'node:crypto';
import { createServer } from 'node:net';
import { parseArgs } from 'node:util';

// A companion radio that exists only in this program, with one simulated repeater behind it. It answers the
// companion protocol on a TCP port, so the app can be tested without a radio. Nothing is transmitted.
//
//   node tools/simulate-companion-radio.mjs --tcp-port 5055
//   npm run headless -- --tcp-host 127.0.0.1 --tcp-port 5055 --data-directory ./dev-data-simulated-radio
//
// The simulated repeater accepts the guest password "guest-test" and the admin password "admin-test".
// --repeater-forgets-login-after-seconds <n> simulates a repeater that restarts. --repeater-is-out-of-range makes it silent.
// --no-neighbour-repeats-messages simulates a repeater whose neighbours do not send a channel message on.

const FRAME_FROM_APP = 0x3c;
const FRAME_TO_APP = 0x3e;
const FRAME_HEADER_BYTE_COUNT = 3;

const COMMAND_APP_START = 1;
const COMMAND_SEND_DIRECT_MESSAGE = 2;
const COMMAND_SEND_CHANNEL_MESSAGE = 3;
const COMMAND_GET_CONTACTS = 4;
const COMMAND_GET_DEVICE_TIME = 5;
const COMMAND_ADD_OR_CHANGE_CONTACT = 9;
const COMMAND_SYNC_NEXT_MESSAGE = 10;
const COMMAND_IMPORT_CONTACT = 18;
const COMMAND_GET_BATTERY_VOLTAGE = 20;
const COMMAND_DEVICE_QUERY = 22;
const COMMAND_SEND_LOGIN = 26;
const COMMAND_SEND_STATUS_REQUEST = 27;
const COMMAND_GET_CHANNEL = 31;
const COMMAND_SEND_TRACE_PATH = 36;
const COMMAND_SEND_TELEMETRY_REQUEST = 39;
const COMMAND_SEND_BINARY_REQUEST = 50;
const COMMAND_SEND_CONTROL_DATA = 55;

const ANSWER_OK = 0;
const ANSWER_ERROR = 1;
const ANSWER_CONTACTS_START = 2;
const ANSWER_CONTACT = 3;
const ANSWER_END_OF_CONTACTS = 4;
const ANSWER_SELF_INFO = 5;
const ANSWER_SENT = 6;
const ANSWER_CURRENT_TIME = 9;
const ANSWER_NO_MORE_MESSAGES = 10;
const ANSWER_BATTERY_VOLTAGE = 12;
const ANSWER_DEVICE_INFO = 13;
const ANSWER_DIRECT_MESSAGE_WITH_SNR = 16;
const ANSWER_CHANNEL_INFO = 18;
const PUSH_MESSAGE_WAITING = 0x83;
const PUSH_LOGIN_SUCCESS = 0x85;
const PUSH_STATUS_ANSWER = 0x87;
const PUSH_RECEIVED_PACKET_LOG = 0x88;
const PUSH_TRACE_RETURN = 0x89;
const PUSH_TELEMETRY_ANSWER = 0x8b;
const PUSH_BINARY_ANSWER = 0x8c;
const PUSH_CONTROL_DATA = 0x8e;

const ERROR_CODE_NOT_FOUND = 2;
const ERROR_CODE_ILLEGAL_ARGUMENT = 6;
const NODE_TYPE_CLIENT = 1;
const NODE_TYPE_REPEATER = 2;
const PUBLIC_KEY_BYTE_COUNT = 32;
const KEY_PREFIX_IN_PUSH_BYTE_COUNT = 6;
const COORDINATE_SCALE = 1e6;
const PATH_LENGTH_DIRECT = 0;
const CONTACT_ROUTE_FIELD_BYTE_COUNT = 64;
const CONTACT_NAME_FIELD_BYTE_COUNT = 32;
const ADVERT_SIGNATURE_BYTE_COUNT = 64;
const ADVERT_FLAG_HAS_POSITION = 0x10;
const ADVERT_FLAG_HAS_FEATURE_1 = 0x20;
const ADVERT_FLAG_HAS_FEATURE_2 = 0x40;
const ADVERT_FLAG_HAS_NAME = 0x80;
const ADVERT_NODE_TYPE_MASK = 0x0f;
const SAVE_DELAY_OF_IMPORTED_CONTACT_MS = 800;
const BINARY_REQUEST_NEIGHBOUR_LIST = 0x06;
const LPP_TYPE_TEMPERATURE = 103;
const LPP_TYPE_HUMIDITY = 104;
const LPP_TYPE_PRESSURE = 115;
const LPP_TYPE_VOLTAGE = 116;
const TEXT_TYPE_COMMAND_LINE = 1;
const PACKET_HEADER_FLOOD_CHANNEL_TEXT = 0x15;
const PACKET_HEADER_DIRECT_TRACE = 0x26;
const CHANNEL_KEY_BYTE_COUNT = 16;
const HMAC_KEY_BYTE_COUNT = 32;
const AES_BLOCK_BYTE_COUNT = 16;
const CONTROL_TYPE_MASK = 0xf0;
const CONTROL_TYPE_NODE_DISCOVERY_REQUEST = 0x80;
const CONTROL_TYPE_NODE_DISCOVERY_ANSWER = 0x90;
const TRACE_HOP_ID_SIZE_MASK = 0x03;
const NEIGHBOUR_SEARCH_COMMAND_LINE = 'discover.neighbors';
const DELAY_OF_RELAYED_COPY_MS = 600;
const DELAY_OF_REPEATS_BY_NEIGHBOURS_MS = 3000;
const DELAY_OF_TRACE_RETURN_MS = 1200;

const GUEST_PASSWORD = 'guest-test';
const ADMIN_PASSWORD = 'admin-test';
const PERMISSION_GUEST = 'guest';
const PERMISSION_ADMIN = 'admin';
const ESTIMATED_ANSWER_TIMEOUT_MS = 2500;
const REPEATER_ANSWER_DELAY_MS = 400;
const PUBLIC_CHANNEL_SECRET_HEX = '8b3387e9c5cdea6ac9e5edbaa115cd72';

const buildSimulatedPublicKey = (label) => createHash('sha256').update(`simulated node: ${label}`).digest();

const SIMULATED_RADIO = { name: 'Simulated Radio', publicKey: buildSimulatedPublicKey('radio'), latitude: 10.0, longitude: 20.0 };
const SIMULATED_REPEATER = { name: 'Hilltop Repeater', type: NODE_TYPE_REPEATER, publicKey: buildSimulatedPublicKey('hilltop'), latitude: 10.05, longitude: 20.05 };
const VALLEY_REPEATER = { name: 'Valley Repeater', type: NODE_TYPE_REPEATER, publicKey: buildSimulatedPublicKey('valley'), latitude: 10.2, longitude: 20.1 };
const RIDGE_REPEATER = { name: 'Ridge Repeater', type: NODE_TYPE_REPEATER, publicKey: buildSimulatedPublicKey('ridge'), latitude: 9.95, longitude: 20.25 };
// The list lives longer than one connection, so a contact that the app adds stays after a reconnect.
const contactsOnSimulatedRadio = [SIMULATED_REPEATER, VALLEY_REPEATER, RIDGE_REPEATER, { name: 'Sam', type: NODE_TYPE_CLIENT, publicKey: buildSimulatedPublicKey('sam'), latitude: 10.01, longitude: 19.98 }];
const QUARRY_REPEATER_PUBLIC_KEY = buildSimulatedPublicKey('quarry');
// The neighbour list lives longer than one connection. A neighbour search adds the quarry repeater to it.
const neighboursOfSimulatedRepeater = [
  { publicKey: VALLEY_REPEATER.publicKey, heardAtSeconds: Math.floor(Date.now() / 1000) - 120, snrDb: 8.5 },
  { publicKey: RIDGE_REPEATER.publicKey, heardAtSeconds: Math.floor(Date.now() / 1000) - 5400, snrDb: -6 },
  { publicKey: buildSimulatedPublicKey('repeater that is not a contact'), heardAtSeconds: Math.floor(Date.now() / 1000) - 30 * 3600, snrDb: 2 },
];
// The valley repeater returns each trace. The ridge repeater returns one trace of three. Other neighbours return none.
const TRACE_RETURN_SNR_BY_NEIGHBOUR = [
  { publicKey: VALLEY_REPEATER.publicKey, returnsEachTraceOf: 1, snrAtNeighbourDb: 6.25, snrBackAtRepeaterDb: 8.5 },
  { publicKey: RIDGE_REPEATER.publicKey, returnsEachTraceOf: 3, snrAtNeighbourDb: -9.5, snrBackAtRepeaterDb: -6 },
];
const NODES_THAT_ANSWER_DISCOVERY = [
  { node: SIMULATED_REPEATER, snrOfRadioAtNodeDb: 9.5, snrOfNodeAtRadioDb: 10.25, rssiOfNodeAtRadioDbm: -71, answerDelayMs: 700 },
  { node: VALLEY_REPEATER, snrOfRadioAtNodeDb: -4.5, snrOfNodeAtRadioDb: -7, rssiOfNodeAtRadioDbm: -112, answerDelayMs: 1900 },
];
const packetCountersOfSimulatedRepeater = { floodSent: 8000, floodReceived: 16000, floodDuplicates: 3400 };

const writeUInt32 = (value) => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value >>> 0); return bytes; };
const writeInt32 = (value) => { const bytes = Buffer.alloc(4); bytes.writeInt32LE(value); return bytes; };
const writeUInt16 = (value) => { const bytes = Buffer.alloc(2); bytes.writeUInt16LE(value); return bytes; };
const writeInt16 = (value) => { const bytes = Buffer.alloc(2); bytes.writeInt16LE(value); return bytes; };
const writeInt16BigEndian = (value) => { const bytes = Buffer.alloc(2); bytes.writeInt16BE(value); return bytes; };
const writeTextInFixedField = (text, byteCount) => { const bytes = Buffer.alloc(byteCount); bytes.write(text, 'utf8'); return bytes; };
const readCurrentTimeSeconds = () => Math.floor(Date.now() / 1000);
const readTextFromFixedField = (bytes) => { const textEnd = bytes.indexOf(0); return bytes.subarray(0, textEnd < 0 ? bytes.length : textEnd).toString('utf8'); };
const writeSnrAsQuarterDecibels = (snrDb) => Buffer.from(Int8Array.of(Math.round(snrDb * 4)).buffer);

class SimulatedCompanionRadio {
  constructor({ socket, repeaterForgetsLoginAfterSeconds, repeaterIsOutOfRange, neighboursRepeatMessages }) {
    this.socket = socket;
    this.repeaterForgetsLoginAfterSeconds = repeaterForgetsLoginAfterSeconds;
    this.repeaterIsOutOfRange = repeaterIsOutOfRange;
    this.neighboursRepeatMessages = neighboursRepeatMessages;
    this.waitingMessageFrames = [];
    this.traceCounter = 0;
    this.receivedBytes = Buffer.alloc(0);
    this.loginPermission = null;
    this.forgetLoginTimer = null;
    this.requestCounter = 0;
    socket.on('data', (data) => this.readFramesFromReceivedBytes(data));
    socket.on('close', () => clearTimeout(this.forgetLoginTimer));
    socket.on('error', () => {});
  }

  readFramesFromReceivedBytes(data) {
    this.receivedBytes = Buffer.concat([this.receivedBytes, data]);
    while (this.receivedBytes.length >= FRAME_HEADER_BYTE_COUNT) {
      if (this.receivedBytes[0] !== FRAME_FROM_APP) {
        this.receivedBytes = this.receivedBytes.subarray(1);
        continue;
      }
      const frameByteCount = this.receivedBytes.readUInt16LE(1);
      if (this.receivedBytes.length < FRAME_HEADER_BYTE_COUNT + frameByteCount) return;
      const commandFrame = this.receivedBytes.subarray(FRAME_HEADER_BYTE_COUNT, FRAME_HEADER_BYTE_COUNT + frameByteCount);
      this.receivedBytes = this.receivedBytes.subarray(FRAME_HEADER_BYTE_COUNT + frameByteCount);
      this.answerCommandFrame(commandFrame);
    }
  }

  sendFrameToApp(...frameParts) {
    const frame = Buffer.concat(frameParts.map((part) => (typeof part === 'number' ? Buffer.from([part]) : part)));
    if (!this.socket.destroyed) this.socket.write(Buffer.concat([Buffer.from([FRAME_TO_APP]), writeUInt16(frame.length), frame]));
  }

  sendFrameToAppAfterRepeaterDelay(...frameParts) {
    setTimeout(() => this.sendFrameToApp(...frameParts), REPEATER_ANSWER_DELAY_MS);
  }

  answerCommandFrame(commandFrame) {
    switch (commandFrame[0]) {
      case COMMAND_APP_START: this.sendSelfInfo(); break;
      case COMMAND_DEVICE_QUERY: this.sendFrameToApp(ANSWER_DEVICE_INFO, 8, Buffer.alloc(6), writeTextInFixedField('1 Jan 2026', 12), Buffer.from('Simulated board\0v1.18.0\0')); break;
      case COMMAND_GET_CONTACTS: this.sendContacts(); break;
      case COMMAND_GET_CHANNEL: this.sendChannel(commandFrame[1]); break;
      case COMMAND_SYNC_NEXT_MESSAGE: this.sendNextWaitingMessage(); break;
      case COMMAND_GET_DEVICE_TIME: this.sendFrameToApp(ANSWER_CURRENT_TIME, writeUInt32(readCurrentTimeSeconds())); break;
      case COMMAND_GET_BATTERY_VOLTAGE: this.sendFrameToApp(ANSWER_BATTERY_VOLTAGE, writeUInt16(4010)); break;
      case COMMAND_SEND_DIRECT_MESSAGE: this.sendDirectMessageOrRunCommandLine(commandFrame); break;
      case COMMAND_SEND_CHANNEL_MESSAGE: this.sendChannelMessageAndSimulateRelay(commandFrame); break;
      case COMMAND_SEND_TRACE_PATH: this.sendTraceAndSimulateReturn(commandFrame); break;
      case COMMAND_SEND_CONTROL_DATA: this.sendControlDataAndSimulateDiscoveryAnswers(commandFrame); break;
      case COMMAND_ADD_OR_CHANGE_CONTACT: this.addOrChangeContact(commandFrame); break;
      case COMMAND_IMPORT_CONTACT: this.importContactFromAdvertPacket(commandFrame.subarray(1)); break;
      case COMMAND_SEND_LOGIN: this.answerLogin(commandFrame); break;
      case COMMAND_SEND_STATUS_REQUEST: this.answerStatusRequest(commandFrame.subarray(1, 1 + PUBLIC_KEY_BYTE_COUNT)); break;
      case COMMAND_SEND_TELEMETRY_REQUEST: this.answerTelemetryRequest(commandFrame.subarray(4, 4 + PUBLIC_KEY_BYTE_COUNT)); break;
      case COMMAND_SEND_BINARY_REQUEST: this.answerBinaryRequest(commandFrame); break;
      default: this.sendFrameToApp(ANSWER_OK);
    }
  }

  sendSelfInfo() {
    this.sendFrameToApp(
      ANSWER_SELF_INFO, NODE_TYPE_CLIENT, 20, 22, SIMULATED_RADIO.publicKey,
      writeInt32(Math.round(SIMULATED_RADIO.latitude * COORDINATE_SCALE)), writeInt32(Math.round(SIMULATED_RADIO.longitude * COORDINATE_SCALE)),
      Buffer.alloc(3), 0, writeUInt32(869525), writeUInt32(250000), 11, 5, Buffer.from(SIMULATED_RADIO.name),
    );
  }

  sendContacts() {
    const recentAdvertSeconds = readCurrentTimeSeconds() - 600;
    this.sendFrameToApp(ANSWER_CONTACTS_START, writeUInt32(contactsOnSimulatedRadio.length));
    for (const contact of contactsOnSimulatedRadio) {
      const lastAdvertSeconds = contact.lastAdvertSeconds ?? recentAdvertSeconds;
      this.sendFrameToApp(
        ANSWER_CONTACT, contact.publicKey, contact.type, 0, contact.routeLengthByte ?? PATH_LENGTH_DIRECT, Buffer.alloc(CONTACT_ROUTE_FIELD_BYTE_COUNT), writeTextInFixedField(contact.name, CONTACT_NAME_FIELD_BYTE_COUNT), writeUInt32(lastAdvertSeconds),
        writeInt32(Math.round(contact.latitude * COORDINATE_SCALE)), writeInt32(Math.round(contact.longitude * COORDINATE_SCALE)), writeUInt32(lastAdvertSeconds),
      );
    }
    this.sendFrameToApp(ANSWER_END_OF_CONTACTS, writeUInt32(recentAdvertSeconds));
  }

  saveContactOnSimulatedRadio(contact) {
    const existingContactIndex = contactsOnSimulatedRadio.findIndex((candidate) => candidate.publicKey.equals(contact.publicKey));
    if (existingContactIndex < 0) contactsOnSimulatedRadio.push(contact);
    else contactsOnSimulatedRadio[existingContactIndex] = contact;
    console.log(`The simulated radio saved the contact "${contact.name}" (${contact.publicKey.toString('hex').slice(0, 12)}).`);
  }

  addOrChangeContact(commandFrame) {
    const routeLengthOffset = 1 + PUBLIC_KEY_BYTE_COUNT + 2;
    const nameOffset = routeLengthOffset + 1 + CONTACT_ROUTE_FIELD_BYTE_COUNT;
    const lastAdvertOffset = nameOffset + CONTACT_NAME_FIELD_BYTE_COUNT;
    if (commandFrame.length < lastAdvertOffset + 4) {
      this.sendFrameToApp(ANSWER_ERROR, ERROR_CODE_ILLEGAL_ARGUMENT);
      return;
    }
    const hasPosition = commandFrame.length >= lastAdvertOffset + 12;
    this.saveContactOnSimulatedRadio({
      publicKey: Buffer.from(commandFrame.subarray(1, 1 + PUBLIC_KEY_BYTE_COUNT)),
      type: commandFrame[1 + PUBLIC_KEY_BYTE_COUNT],
      routeLengthByte: commandFrame[routeLengthOffset],
      name: readTextFromFixedField(commandFrame.subarray(nameOffset, lastAdvertOffset)),
      lastAdvertSeconds: commandFrame.readUInt32LE(lastAdvertOffset),
      latitude: hasPosition ? commandFrame.readInt32LE(lastAdvertOffset + 4) / COORDINATE_SCALE : 0,
      longitude: hasPosition ? commandFrame.readInt32LE(lastAdvertOffset + 8) / COORDINATE_SCALE : 0,
    });
    this.sendFrameToApp(ANSWER_OK);
  }

  // A real radio checks the signature of the advert. This simulation does not. It saves the contact after a delay, as a real radio does.
  importContactFromAdvertPacket(advertPacketBytes) {
    const routeByteCount = ((advertPacketBytes[1] >> 6) + 1) * (advertPacketBytes[1] & 63);
    const payload = advertPacketBytes.subarray(2 + routeByteCount);
    const flagsOffset = PUBLIC_KEY_BYTE_COUNT + 4 + ADVERT_SIGNATURE_BYTE_COUNT;
    if (payload.length <= flagsOffset) {
      this.sendFrameToApp(ANSWER_ERROR, ERROR_CODE_ILLEGAL_ARGUMENT);
      return;
    }
    const flags = payload[flagsOffset];
    let readOffset = flagsOffset + 1;
    let latitude = 0;
    let longitude = 0;
    if (flags & ADVERT_FLAG_HAS_POSITION) {
      latitude = payload.readInt32LE(readOffset) / COORDINATE_SCALE;
      longitude = payload.readInt32LE(readOffset + 4) / COORDINATE_SCALE;
      readOffset += 8;
    }
    if (flags & ADVERT_FLAG_HAS_FEATURE_1) readOffset += 2;
    if (flags & ADVERT_FLAG_HAS_FEATURE_2) readOffset += 2;
    const contact = {
      publicKey: Buffer.from(payload.subarray(0, PUBLIC_KEY_BYTE_COUNT)),
      type: flags & ADVERT_NODE_TYPE_MASK,
      routeLengthByte: 0xff,
      name: flags & ADVERT_FLAG_HAS_NAME ? payload.subarray(readOffset).toString('utf8') : '',
      lastAdvertSeconds: payload.readUInt32LE(PUBLIC_KEY_BYTE_COUNT),
      latitude,
      longitude,
    };
    this.sendFrameToApp(ANSWER_OK);
    setTimeout(() => this.saveContactOnSimulatedRadio(contact), SAVE_DELAY_OF_IMPORTED_CONTACT_MS);
  }

  sendChannel(channelIndex) {
    if (channelIndex !== 0) {
      this.sendFrameToApp(ANSWER_ERROR, ERROR_CODE_NOT_FOUND);
      return;
    }
    this.sendFrameToApp(ANSWER_CHANNEL_INFO, 0, writeTextInFixedField('Public', 32), Buffer.from(PUBLIC_CHANNEL_SECRET_HEX, 'hex'));
  }

  // Returns the tag of the request. The radio gives the same tag in the answer to a telemetry or a binary request.
  sendSentAnswer() {
    this.requestCounter += 1;
    const tag = 0x51000000 + this.requestCounter;
    this.sendFrameToApp(ANSWER_SENT, 0, writeUInt32(tag), writeUInt32(ESTIMATED_ANSWER_TIMEOUT_MS));
    return tag;
  }

  // The radio refuses a request to a node that is not a contact. Only the simulated repeater answers a request.
  sendSentAnswerWhenTargetIsSimulatedRepeater(targetPublicKey) {
    if (!contactsOnSimulatedRadio.some((contact) => contact.publicKey.equals(targetPublicKey))) {
      this.sendFrameToApp(ANSWER_ERROR, ERROR_CODE_NOT_FOUND);
      return null;
    }
    const tag = this.sendSentAnswer();
    return SIMULATED_REPEATER.publicKey.equals(targetPublicKey) && !this.repeaterIsOutOfRange ? tag : null;
  }

  // A real repeater gives no answer to a wrong password. An empty password is valid only after a login.
  answerLogin(commandFrame) {
    const tag = this.sendSentAnswerWhenTargetIsSimulatedRepeater(commandFrame.subarray(1, 1 + PUBLIC_KEY_BYTE_COUNT));
    if (tag === null) return;
    const password = commandFrame.subarray(1 + PUBLIC_KEY_BYTE_COUNT).toString('utf8');
    if (password === ADMIN_PASSWORD) this.loginPermission = PERMISSION_ADMIN;
    else if (password === GUEST_PASSWORD) this.loginPermission = PERMISSION_GUEST;
    else if (password !== '' || this.loginPermission === null) {
      console.log('login refused: the repeater stays silent');
      return;
    }
    console.log(`login accepted as ${this.loginPermission}`);
    if (this.repeaterForgetsLoginAfterSeconds > 0) {
      clearTimeout(this.forgetLoginTimer);
      this.forgetLoginTimer = setTimeout(() => {
        this.loginPermission = null;
        console.log('the repeater restarted and forgot the login');
      }, this.repeaterForgetsLoginAfterSeconds * 1000);
    }
    const isAdmin = this.loginPermission === PERMISSION_ADMIN ? 1 : 0;
    this.sendFrameToAppAfterRepeaterDelay(PUSH_LOGIN_SUCCESS, isAdmin, SIMULATED_REPEATER.publicKey.subarray(0, KEY_PREFIX_IN_PUSH_BYTE_COUNT), writeUInt32(readCurrentTimeSeconds()), isAdmin ? 3 : 1, 2);
  }

  answerStatusRequest(targetPublicKey) {
    const tag = this.sendSentAnswerWhenTargetIsSimulatedRepeater(targetPublicKey);
    if (tag === null || this.loginPermission === null) return;
    const uptimeSeconds = 367200 + this.requestCounter * 60;
    const counters = packetCountersOfSimulatedRepeater;
    this.sendFrameToAppAfterRepeaterDelay(
      PUSH_STATUS_ANSWER, 0, SIMULATED_REPEATER.publicKey.subarray(0, KEY_PREFIX_IN_PUSH_BYTE_COUNT),
      writeUInt16(3950 - this.requestCounter * 3), writeUInt16(0), writeInt16(-112), writeInt16(-78),
      writeUInt32(counters.floodReceived + 2234), writeUInt32(counters.floodSent + 1120), writeUInt32(2100), writeUInt32(uptimeSeconds),
      writeUInt32(counters.floodSent), writeUInt32(1120), writeUInt32(counters.floodReceived), writeUInt32(2234),
      writeUInt16(0), writeInt16(38), writeUInt16(12), writeUInt16(counters.floodDuplicates), writeUInt32(9000), writeUInt32(41),
    );
  }

  // ---- Waiting messages ----

  sendNextWaitingMessage() {
    const waitingMessageFrame = this.waitingMessageFrames.shift();
    if (waitingMessageFrame) this.sendFrameToApp(waitingMessageFrame);
    else this.sendFrameToApp(ANSWER_NO_MORE_MESSAGES);
  }

  queueMessageFromSimulatedRepeater(textType, text) {
    this.waitingMessageFrames.push(Buffer.concat([
      Buffer.from([ANSWER_DIRECT_MESSAGE_WITH_SNR]), writeSnrAsQuarterDecibels(9.5), Buffer.alloc(2), SIMULATED_REPEATER.publicKey.subarray(0, KEY_PREFIX_IN_PUSH_BYTE_COUNT),
      Buffer.from([PATH_LENGTH_DIRECT, textType]), writeUInt32(readCurrentTimeSeconds()), Buffer.from(text),
    ]));
    this.sendFrameToApp(PUSH_MESSAGE_WAITING);
  }

  // ---- Commands for the simulated repeater ----

  // A real repeater runs a command only for an admin. It gives no answer to a guest.
  sendDirectMessageOrRunCommandLine(commandFrame) {
    const textType = commandFrame[1];
    const targetKeyPrefix = commandFrame.subarray(7, 7 + KEY_PREFIX_IN_PUSH_BYTE_COUNT);
    this.sendSentAnswer();
    const targetIsSimulatedRepeater = SIMULATED_REPEATER.publicKey.subarray(0, KEY_PREFIX_IN_PUSH_BYTE_COUNT).equals(targetKeyPrefix);
    if (textType !== TEXT_TYPE_COMMAND_LINE || !targetIsSimulatedRepeater || this.repeaterIsOutOfRange) return;
    const commandLineText = commandFrame.subarray(7 + KEY_PREFIX_IN_PUSH_BYTE_COUNT).toString('utf8').trim();
    if (this.loginPermission !== PERMISSION_ADMIN) {
      console.log(`command "${commandLineText}" ignored: no admin login`);
      return;
    }
    console.log(`the repeater runs the command "${commandLineText}"`);
    let answerText = 'Unknown command';
    if (commandLineText === NEIGHBOUR_SEARCH_COMMAND_LINE) {
      answerText = 'OK - Discover sent';
      this.addAnswersOfNeighbourSearchToNeighbourList();
    }
    setTimeout(() => this.queueMessageFromSimulatedRepeater(TEXT_TYPE_COMMAND_LINE, answerText), REPEATER_ANSWER_DELAY_MS);
  }

  addAnswersOfNeighbourSearchToNeighbourList() {
    const heardAtSeconds = readCurrentTimeSeconds();
    for (const neighbour of neighboursOfSimulatedRepeater) if (neighbour.publicKey.equals(VALLEY_REPEATER.publicKey)) neighbour.heardAtSeconds = heardAtSeconds;
    if (!neighboursOfSimulatedRepeater.some((neighbour) => neighbour.publicKey.equals(QUARRY_REPEATER_PUBLIC_KEY))) neighboursOfSimulatedRepeater.push({ publicKey: QUARRY_REPEATER_PUBLIC_KEY, heardAtSeconds, snrDb: -1.5 });
  }

  // ---- Channel message and the copy that the repeater relays ----

  buildChannelPacketRelayedBySimulatedRepeater(senderTimestamp, packetText) {
    const channelKey = Buffer.from(PUBLIC_CHANNEL_SECRET_HEX, 'hex').subarray(0, CHANNEL_KEY_BYTE_COUNT);
    const textBytes = Buffer.from(packetText, 'utf8');
    const plaintext = Buffer.alloc(Math.ceil((4 + 1 + textBytes.length + 1) / AES_BLOCK_BYTE_COUNT) * AES_BLOCK_BYTE_COUNT);
    plaintext.writeUInt32LE(senderTimestamp, 0);
    textBytes.copy(plaintext, 5);
    const cipher = createCipheriv('aes-128-ecb', channelKey, null);
    cipher.setAutoPadding(false);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const hmacKey = Buffer.alloc(HMAC_KEY_BYTE_COUNT);
    channelKey.copy(hmacKey);
    const payload = Buffer.concat([createHash('sha256').update(channelKey).digest().subarray(0, 1), createHmac('sha256', hmacKey).update(ciphertext).digest().subarray(0, 2), ciphertext]);
    return Buffer.concat([Buffer.from([PACKET_HEADER_FLOOD_CHANNEL_TEXT, 1]), SIMULATED_REPEATER.publicKey.subarray(0, 1), payload]);
  }

  // The repeater receives the message and sends it on. Some seconds later, two neighbours of the repeater repeat it.
  sendChannelMessageAndSimulateRelay(commandFrame) {
    const senderTimestamp = commandFrame.readUInt32LE(3);
    const text = commandFrame.subarray(7).toString('utf8');
    this.sendFrameToApp(ANSWER_OK);
    if (commandFrame[2] !== 0 || this.repeaterIsOutOfRange) return;
    const counters = packetCountersOfSimulatedRepeater;
    setTimeout(() => {
      counters.floodReceived += 1;
      counters.floodSent += 1;
      this.sendFrameToApp(PUSH_RECEIVED_PACKET_LOG, writeSnrAsQuarterDecibels(10.25), Buffer.from(Int8Array.of(-71).buffer), this.buildChannelPacketRelayedBySimulatedRepeater(senderTimestamp, `${SIMULATED_RADIO.name}: ${text}`));
    }, DELAY_OF_RELAYED_COPY_MS);
    if (!this.neighboursRepeatMessages) return;
    setTimeout(() => {
      counters.floodReceived += 2;
      counters.floodDuplicates += 2;
    }, DELAY_OF_REPEATS_BY_NEIGHBOURS_MS);
  }

  // ---- Trace ----

  // The simulation knows only the path radio, simulated repeater, neighbour, simulated repeater, radio.
  sendTraceAndSimulateReturn(commandFrame) {
    const tagBytes = commandFrame.subarray(1, 5);
    const flags = commandFrame[9];
    const hopIdByteCount = 1 << (flags & TRACE_HOP_ID_SIZE_MASK);
    const pathBytes = commandFrame.subarray(10);
    if (pathBytes.length === 0 || pathBytes.length % hopIdByteCount !== 0) {
      this.sendFrameToApp(ANSWER_ERROR, ERROR_CODE_ILLEGAL_ARGUMENT);
      return;
    }
    this.sendFrameToApp(ANSWER_SENT, 0, tagBytes, writeUInt32(ESTIMATED_ANSWER_TIMEOUT_MS));
    const hopIds = [];
    for (let offset = 0; offset < pathBytes.length; offset += hopIdByteCount) hopIds.push(pathBytes.subarray(offset, offset + hopIdByteCount));
    const hopIdNamesNode = (hopId, publicKey) => publicKey.subarray(0, hopIdByteCount).equals(hopId);
    const pathStartsAndEndsAtSimulatedRepeater = hopIds.length === 3 && hopIdNamesNode(hopIds[0], SIMULATED_REPEATER.publicKey) && hopIdNamesNode(hopIds[2], SIMULATED_REPEATER.publicKey);
    if (!pathStartsAndEndsAtSimulatedRepeater || this.repeaterIsOutOfRange) return;
    this.traceCounter += 1;
    const traceNumber = this.traceCounter;
    const snrOfRadioAtRepeater = writeSnrAsQuarterDecibels(9.5);
    // The radio hears the repeater send the packet on to the neighbour.
    const relayedTracePacket = Buffer.concat([Buffer.from([PACKET_HEADER_DIRECT_TRACE, 1]), snrOfRadioAtRepeater, tagBytes, Buffer.alloc(4), Buffer.from([flags]), pathBytes]);
    setTimeout(() => this.sendFrameToApp(PUSH_RECEIVED_PACKET_LOG, writeSnrAsQuarterDecibels(10.25), Buffer.from(Int8Array.of(-71).buffer), relayedTracePacket), REPEATER_ANSWER_DELAY_MS);
    const neighbour = TRACE_RETURN_SNR_BY_NEIGHBOUR.find((candidate) => hopIdNamesNode(hopIds[1], candidate.publicKey));
    if (!neighbour || traceNumber % neighbour.returnsEachTraceOf !== 0) {
      console.log(`trace ${traceNumber}: the neighbour ${hopIds[1].toString('hex')} did not return it`);
      return;
    }
    setTimeout(() => this.sendFrameToApp(
      PUSH_TRACE_RETURN, 0, pathBytes.length, flags, tagBytes, Buffer.alloc(4), pathBytes,
      snrOfRadioAtRepeater, writeSnrAsQuarterDecibels(neighbour.snrAtNeighbourDb), writeSnrAsQuarterDecibels(neighbour.snrBackAtRepeaterDb), writeSnrAsQuarterDecibels(10.25),
    ), DELAY_OF_TRACE_RETURN_MS);
  }

  // ---- Discovery of the nodes in direct range ----

  sendControlDataAndSimulateDiscoveryAnswers(commandFrame) {
    this.sendFrameToApp(ANSWER_OK);
    if ((commandFrame[1] & CONTROL_TYPE_MASK) !== CONTROL_TYPE_NODE_DISCOVERY_REQUEST || (commandFrame[2] & (1 << NODE_TYPE_REPEATER)) === 0) return;
    const tagBytes = Buffer.from(commandFrame.subarray(3, 7));
    for (const { node, snrOfRadioAtNodeDb, snrOfNodeAtRadioDb, rssiOfNodeAtRadioDbm, answerDelayMs } of NODES_THAT_ANSWER_DISCOVERY) {
      if (node === SIMULATED_REPEATER && this.repeaterIsOutOfRange) continue;
      setTimeout(() => this.sendFrameToApp(
        PUSH_CONTROL_DATA, writeSnrAsQuarterDecibels(snrOfNodeAtRadioDb), Buffer.from(Int8Array.of(rssiOfNodeAtRadioDbm).buffer), 0,
        CONTROL_TYPE_NODE_DISCOVERY_ANSWER | NODE_TYPE_REPEATER, writeSnrAsQuarterDecibels(snrOfRadioAtNodeDb), tagBytes, node.publicKey,
      ), answerDelayMs);
    }
  }

  answerTelemetryRequest(targetPublicKey) {
    const tag = this.sendSentAnswerWhenTargetIsSimulatedRepeater(targetPublicKey);
    if (tag === null || this.loginPermission === null) return;
    const readings = [Buffer.from([1, LPP_TYPE_VOLTAGE]), writeInt16BigEndian(395), Buffer.from([1, LPP_TYPE_TEMPERATURE]), writeInt16BigEndian(234)];
    // A guest gets the base readings only.
    if (this.loginPermission === PERMISSION_ADMIN) readings.push(Buffer.from([2, LPP_TYPE_HUMIDITY, 122]), Buffer.from([2, LPP_TYPE_PRESSURE]), writeInt16BigEndian(10132));
    this.sendFrameToAppAfterRepeaterDelay(PUSH_TELEMETRY_ANSWER, 0, SIMULATED_REPEATER.publicKey.subarray(0, KEY_PREFIX_IN_PUSH_BYTE_COUNT), ...readings);
  }

  answerBinaryRequest(commandFrame) {
    const tag = this.sendSentAnswerWhenTargetIsSimulatedRepeater(commandFrame.subarray(1, 1 + PUBLIC_KEY_BYTE_COUNT));
    const request = commandFrame.subarray(1 + PUBLIC_KEY_BYTE_COUNT);
    if (tag === null || this.loginPermission === null || request[0] !== BINARY_REQUEST_NEIGHBOUR_LIST) return;
    const maximumNeighbourCount = request[2];
    const keyPrefixByteCount = request[6];
    const newestNeighboursFirst = [...neighboursOfSimulatedRepeater].sort((first, second) => second.heardAtSeconds - first.heardAtSeconds);
    const listedNeighbours = newestNeighboursFirst.slice(0, maximumNeighbourCount);
    const currentTimeSeconds = readCurrentTimeSeconds();
    this.sendFrameToAppAfterRepeaterDelay(
      PUSH_BINARY_ANSWER, 0, writeUInt32(tag), writeUInt16(neighboursOfSimulatedRepeater.length), writeUInt16(listedNeighbours.length),
      ...listedNeighbours.flatMap((neighbour) => [neighbour.publicKey.subarray(0, keyPrefixByteCount), writeUInt32(currentTimeSeconds - neighbour.heardAtSeconds), writeSnrAsQuarterDecibels(neighbour.snrDb)]),
    );
  }
}

const { values: options } = parseArgs({
  options: {
    'tcp-port': { type: 'string', default: '5055' },
    'repeater-forgets-login-after-seconds': { type: 'string', default: '0' },
    'repeater-is-out-of-range': { type: 'boolean', default: false },
    'no-neighbour-repeats-messages': { type: 'boolean', default: false },
  },
});

const server = createServer((socket) => {
  console.log('the app connected');
  new SimulatedCompanionRadio({
    socket,
    repeaterForgetsLoginAfterSeconds: Number(options['repeater-forgets-login-after-seconds']),
    repeaterIsOutOfRange: options['repeater-is-out-of-range'],
    neighboursRepeatMessages: !options['no-neighbour-repeats-messages'],
  });
});
server.listen(Number(options['tcp-port']), '127.0.0.1', () => {
  console.log(`simulated companion radio on 127.0.0.1:${options['tcp-port']}`);
  console.log(`repeater "${SIMULATED_REPEATER.name}": guest password "${GUEST_PASSWORD}", admin password "${ADMIN_PASSWORD}"`);
});
