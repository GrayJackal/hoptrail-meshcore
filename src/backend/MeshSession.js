import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { SerialPort } from 'serialport';
import { CompanionRadioLink } from './CompanionRadioLink.js';
import { CONTACT_SOURCE_ADVERT_PACKET, NODE_TYPE_CLIENT, buildContactLink, readContactFromLinkOrPublicKey } from './contact-link.js';
import { DashboardSettings } from './DashboardSettings.js';
import { INSTALL_STAGE_CONNECTING, installFirmwareOnEsp32 } from './firmware/Esp32FirmwareInstaller.js';
import { FirmwareCatalog, INSTALL_METHOD_UF2 } from './firmware/FirmwareCatalog.js';
import { loadRadioPresets } from './firmware/RadioPresetList.js';
import { installFirmwareOnUf2Drive, listUf2BootloaderDrives } from './firmware/Uf2FirmwareInstaller.js';
import { MessageArchive } from './MessageArchive.js';
import { OnwardRelayCheck } from './OnwardRelayCheck.js';
import { PublicNodeDirectory } from './PublicNodeDirectory.js';
import { RadioRangeSearch } from './RadioRangeSearch.js';
import { ReceivedPacketDecoder } from './ReceivedPacketDecoder.js';
import { RepeaterMonitor } from './RepeaterMonitor.js';
import { RepeaterPasswordStore } from './RepeaterPasswordStore.js';
import { RepeaterReachTest } from './RepeaterReachTest.js';

export const DELIVERY_STATE_SENDING = 'sending';
export const DELIVERY_STATE_SENT = 'sent';
export const DELIVERY_STATE_HEARD_BY_REPEATERS = 'heard';
export const DELIVERY_STATE_DELIVERED = 'delivered';
export const DELIVERY_STATE_UNCONFIRMED = 'unconfirmed';
export const DELIVERY_STATE_FAILED = 'failed';

const MAXIMUM_MESSAGES_IN_SNAPSHOT = 4000;
const PACKET_COPY_LIFETIME_MS = 10 * 60 * 1000;
const PACKET_COPY_CLEANUP_INTERVAL_MS = 60 * 1000;
const ACKNOWLEDGEMENT_WAIT_FACTOR = 1.3;
const MINIMUM_ACKNOWLEDGEMENT_WAIT_MS = 8000;
const CHANNEL_KEY_BYTE_COUNT = 16;
const SHARED_SECRET_PATTERN = /^[0-9a-f]{32}$/i;
const HASHTAG_NAME_PATTERN = /^#[a-z0-9][a-z0-9_-]{0,29}$/i;
const SENDER_SEPARATOR = ': ';
const ESP32_UPDATE_FLASH_ADDRESS = 0x10000;
const ESP32_FULL_IMAGE_FLASH_ADDRESS = 0;
const NODE_NAME_MAXIMUM_LENGTH = 23;
const OFFICIAL_VERSION_PATTERN = /^v\d+\.\d+/;
const INSTALL_STAGE_DOWNLOADING = 'downloading';
const INSTALL_STAGE_DONE = 'done';
const WAIT_AFTER_RADIO_RESTART_MS = 1500;
const REGIONAL_PROFILE_PORTUGAL = 'portugal';
const WAIT_AFTER_FAILED_NODE_DIRECTORY_DOWNLOAD_MS = 60 * 60 * 1000;
const RECIPIENT_KEY_PREFIX_PATTERN = /^[0-9a-f]{12,64}$/i;
const RADIO_KEY_PREFIX_LENGTH = 12;
const CONTACT_NAME_MAXIMUM_BYTES = 31;
const KEY_CHARACTERS_IN_PLACEHOLDER_NAME = 8;
const CONTACT_RELOAD_ATTEMPTS_AFTER_ADD = 5;
const WAIT_BETWEEN_CONTACT_RELOADS_MS = 600;
const NEIGHBOUR_KEY_PREFIX_PATTERN = /^[0-9a-f]{4,64}$/i;

const buildChannelConversationKey = (channelIndex) => `channel:${channelIndex}`;
const buildDirectConversationKey = (publicKeyPrefix) => `direct:${publicKeyPrefix.slice(0, 12)}`;
const hashText = (text) => createHash('sha1').update(text).digest('hex').slice(0, 12);
const buildPacketCopyKey = (channelIndex, senderTimestamp, packetText) => `${channelIndex}|${senderTimestamp}|${packetText}`;

function shortenTextToByteCount(text, maximumByteCount) {
  let shortenedText = text;
  while (Buffer.byteLength(shortenedText, 'utf8') > maximumByteCount) shortenedText = [...shortenedText].slice(0, -1).join('');
  return shortenedText;
}

// The session joins the radio link, the settings and the message archive. It holds the state that the user
// interface shows, and it reports each change as an update that the server sends to the open pages.
export class MeshSession extends EventEmitter {
  constructor({ dataDirectoryPath, hasDesktopShell = false, passwordTextProtector = null }) {
    super();
    this.hasDesktopShell = hasDesktopShell;
    this.settings = new DashboardSettings(join(dataDirectoryPath, 'settings.json'));
    this.messageArchive = new MessageArchive(join(dataDirectoryPath, 'messages.ndjson'));
    this.packetDecoder = new ReceivedPacketDecoder();
    this.radioLink = new CompanionRadioLink();
    this.firmwareCatalog = new FirmwareCatalog();
    this.publicNodeDirectory = new PublicNodeDirectory(join(dataDirectoryPath, 'public-node-directory.json'));
    this.repeaterPasswordStore = new RepeaterPasswordStore({ passwordFilePath: join(dataDirectoryPath, 'repeater-passwords.json'), textProtector: passwordTextProtector });
    this.repeaterMonitor = new RepeaterMonitor({
      radioLink: this.radioLink,
      passwordStore: this.repeaterPasswordStore,
      reportChangedState: (repeaterMonitor) => this.sendUpdate({ type: 'repeater-monitor-changed', repeaterMonitor }),
    });
    this.repeaterReachTest = new RepeaterReachTest({
      radioLink: this.radioLink,
      packetDecoder: this.packetDecoder,
      resultFilePath: join(dataDirectoryPath, 'repeater-reach-results.json'),
      reportChangedState: (repeaterReachTest) => this.sendUpdate({ type: 'repeater-reach-test-changed', repeaterReachTest }),
    });
    this.radioRangeSearch = new RadioRangeSearch({
      radioLink: this.radioLink,
      readConnectedRadioPublicKey: () => this.companion?.publicKey ?? null,
      resultFilePath: join(dataDirectoryPath, 'nodes-in-range-of-radio.json'),
      reportChangedState: (radioRangeSearch) => this.sendUpdate({ type: 'radio-range-search-changed', radioRangeSearch }),
    });
    this.onwardRelayCheck = new OnwardRelayCheck({
      readRepeaterStatus: () => this.repeaterMonitor.readStatusOutsideSchedule(),
      findMessageById: (messageId) => this.messageArchive.findMessageById(messageId),
      saveCheckStateInMessage: (messageId, onwardRelay) => this.saveOnwardRelayCheckStateInMessage(messageId, onwardRelay),
    });
    this.isDownloadingPublicNodeDirectory = false;
    this.publicNodeDirectoryDownloadNotBeforeMs = 0;
    this.isInstallingFirmware = false;
    this.companion = null;
    this.isConnected = false;
    this.connectionProblem = null;
    this.contacts = [];
    this.channels = [];
    this.packetCopiesByKey = new Map();
    this.messageIdByPacketCopyKey = new Map();
    this.outgoingMessageCounter = 0;
    this.packetCopyCleanupTimer = null;
    this.listenToRadioLink();
  }

  start() {
    this.settings.loadFromFile();
    this.messageArchive.loadMessagesFromFile();
    this.publicNodeDirectory.loadFromCacheFile();
    this.repeaterPasswordStore.loadKeptPasswordsFromFile();
    this.repeaterReachTest.loadResultsFromFile();
    this.radioRangeSearch.loadResultFromFile();
    this.packetCopyCleanupTimer = setInterval(() => this.forgetOldPacketCopies(), PACKET_COPY_CLEANUP_INTERVAL_MS);
    if (this.settings.values.connection) this.radioLink.connectAndStayConnected(this.settings.values.connection);
  }

  stop() {
    clearInterval(this.packetCopyCleanupTimer);
    this.repeaterMonitor.stopReadingStatus();
    this.radioLink.disconnect();
  }

  sendUpdate(update) {
    this.emit('update', update);
  }

  // ---- State for the user interface ----

  buildConnectionState() {
    return { isConnected: this.isConnected, problem: this.connectionProblem, settings: this.settings.values.connection };
  }

  listChannelsWithoutKeys() {
    return this.channels.filter((channel) => channel.name).map((channel) => ({ channelIndex: channel.channelIndex, name: channel.name }));
  }

  listFreeChannelSlotIndexes() {
    return this.channels.filter((channel) => !channel.name && channel.channelIndex > 0).map((channel) => channel.channelIndex);
  }

  readConnectedRadioKeyPrefix() {
    return this.companion?.publicKey.slice(0, RADIO_KEY_PREFIX_LENGTH) ?? null;
  }

  // Each radio has its own channels, so a message shows only for the radio that received it or sent it.
  isMessageOfConnectedRadio(message) {
    const connectedRadioKeyPrefix = this.readConnectedRadioKeyPrefix();
    return !message.radioPublicKeyPrefix || !connectedRadioKeyPrefix || message.radioPublicKeyPrefix === connectedRadioKeyPrefix;
  }

  buildSnapshot() {
    return {
      connection: this.buildConnectionState(),
      companion: this.companion,
      contacts: this.contacts,
      channels: this.listChannelsWithoutKeys(),
      freeChannelSlotIndexes: this.listFreeChannelSlotIndexes(),
      messages: this.messageArchive.listMessagesOldestFirst().filter((message) => this.isMessageOfConnectedRadio(message)).slice(-MAXIMUM_MESSAGES_IN_SNAPSHOT),
      settings: this.settings.values,
      hasDesktopShell: this.hasDesktopShell,
      repeaterMonitor: this.repeaterMonitor.buildStateForUserInterface(),
      repeaterReachTest: this.repeaterReachTest.buildStateForUserInterface(),
      radioRangeSearch: this.radioRangeSearch.buildStateForUserInterface(),
    };
  }

  addContactLinkToCompanion(companion) {
    return { ...companion, contactLink: buildContactLink({ name: companion.name, publicKey: companion.publicKey, nodeType: NODE_TYPE_CLIENT }) };
  }

  findOwnRepeaterPublicKey() {
    const repeaterKeyPrefix = (this.settings.values.ownRepeaterPublicKeyPrefix ?? '').toLowerCase();
    if (!repeaterKeyPrefix) return null;
    return this.contacts.find((contact) => contact.publicKey.startsWith(repeaterKeyPrefix))?.publicKey ?? null;
  }

  // The radio sends a request only to a contact, so the monitor gets the repeater only while the radio has it as a contact.
  giveOwnRepeaterAndConnectionStateToMonitor() {
    this.repeaterMonitor.applyRepeaterAndRadioState({ repeaterPublicKey: this.findOwnRepeaterPublicKey(), isRadioConnected: this.isConnected });
  }

  // ---- Radio events ----

  listenToRadioLink() {
    this.radioLink.on('connected', ({ companion }) => {
      const isDifferentRadio = this.companion?.publicKey !== companion.publicKey;
      this.companion = this.addContactLinkToCompanion(companion);
      this.isConnected = true;
      this.connectionProblem = null;
      if (!isDifferentRadio) {
        this.sendUpdate({ type: 'connection-changed', connection: this.buildConnectionState(), companion: this.companion });
        this.giveOwnRepeaterAndConnectionStateToMonitor();
        return;
      }
      // The contacts, the channels and the messages of the radio before must not show for this radio.
      this.contacts = [];
      this.channels = [];
      this.packetDecoder.setChannels([]);
      this.giveOwnRepeaterAndConnectionStateToMonitor();
      this.sendUpdate({ type: 'snapshot', snapshot: this.buildSnapshot() });
    });
    this.radioLink.on('companion-changed', ({ companion }) => {
      this.companion = this.addContactLinkToCompanion(companion);
      this.sendUpdate({ type: 'connection-changed', connection: this.buildConnectionState(), companion: this.companion });
    });
    this.radioLink.on('disconnected', ({ reason }) => {
      this.isConnected = false;
      this.connectionProblem = reason;
      this.sendUpdate({ type: 'connection-changed', connection: this.buildConnectionState(), companion: this.companion });
      this.giveOwnRepeaterAndConnectionStateToMonitor();
    });
    this.radioLink.on('contacts', ({ contacts }) => {
      this.contacts = contacts;
      this.sendUpdate({ type: 'contacts-changed', contacts });
      this.giveOwnRepeaterAndConnectionStateToMonitor();
      this.downloadPublicNodeDirectoryWhenOutdated();
    });
    this.radioLink.on('channels', ({ channels }) => {
      this.channels = channels;
      this.packetDecoder.setChannels(channels);
      this.sendUpdate({ type: 'channels-changed', channels: this.listChannelsWithoutKeys(), freeChannelSlotIndexes: this.listFreeChannelSlotIndexes() });
    });
    this.radioLink.on('channel-message', (radioMessage) => this.recordIncomingChannelMessage(radioMessage));
    this.radioLink.on('direct-message', (radioMessage) => this.recordIncomingDirectMessage(radioMessage));
    this.radioLink.on('received-packet', (receivedPacket) => this.recordReceivedPacket(receivedPacket));
    this.radioLink.on('send-confirmed', ({ acknowledgementCode }) => this.markDirectMessageAsDelivered(acknowledgementCode));
  }

  saveMessageAndSendUpdate(message) {
    this.messageArchive.saveMessage(message);
    this.sendUpdate({ type: 'message-saved', message });
  }

  recordIncomingChannelMessage({ channelIndex, hopCount, senderTimestamp, packetText, snr }) {
    const messageId = `c|${this.readConnectedRadioKeyPrefix()}|${channelIndex}|${senderTimestamp}|${hashText(packetText)}`;
    if (this.messageArchive.findMessageById(messageId)) return;
    const separatorIndex = packetText.indexOf(SENDER_SEPARATOR);
    const senderName = separatorIndex > 0 ? packetText.slice(0, separatorIndex) : 'Unknown';
    const text = separatorIndex > 0 ? packetText.slice(separatorIndex + SENDER_SEPARATOR.length) : packetText;
    const packetCopyKey = buildPacketCopyKey(channelIndex, senderTimestamp, packetText);
    const message = {
      id: messageId,
      radioPublicKeyPrefix: this.readConnectedRadioKeyPrefix(),
      conversationKey: buildChannelConversationKey(channelIndex),
      text,
      senderName,
      senderPublicKeyPrefix: this.contacts.find((contact) => contact.name === senderName)?.publicKey.slice(0, 12) ?? null,
      isOutgoing: false,
      timestampMs: Date.now(),
      senderTimestamp,
      hopCount,
      snr: Number.isFinite(snr) ? snr : null,
      routes: this.listPacketCopiesSortedByHopCount(packetCopyKey),
    };
    this.messageIdByPacketCopyKey.set(packetCopyKey, messageId);
    this.saveMessageAndSendUpdate(message);
    if (this.companion && text.includes(`@[${this.companion.name}]`)) this.emit('mention-received', message);
  }

  recordIncomingDirectMessage({ senderPublicKeyPrefix, hopCount, senderTimestamp, text, snr }) {
    const messageId = `d|${this.readConnectedRadioKeyPrefix()}|${senderPublicKeyPrefix}|${senderTimestamp}|${hashText(text)}`;
    if (this.messageArchive.findMessageById(messageId)) return;
    const sender = this.contacts.find((contact) => contact.publicKey.startsWith(senderPublicKeyPrefix));
    const message = {
      id: messageId,
      radioPublicKeyPrefix: this.readConnectedRadioKeyPrefix(),
      conversationKey: buildDirectConversationKey(senderPublicKeyPrefix),
      text,
      senderName: sender?.name ?? `Unknown (${senderPublicKeyPrefix.slice(0, 6)})`,
      senderPublicKeyPrefix,
      isOutgoing: false,
      timestampMs: Date.now(),
      senderTimestamp,
      hopCount,
      snr: Number.isFinite(snr) ? snr : null,
      routes: [],
    };
    this.saveMessageAndSendUpdate(message);
    this.emit('direct-message-received', message);
  }

  // ---- Routes of channel packets ----

  // The radio reports each copy of a packet that it hears: the first copy and the copies that repeaters relay.
  // A copy can arrive before or after the radio gives the message itself, so the copies are kept for some minutes.
  recordReceivedPacket({ rawPacketBytes, snr, rssi }) {
    const decodedPacket = this.packetDecoder.decodeReceivedPacket(rawPacketBytes);
    const channelMessage = decodedPacket?.channelMessage;
    if (!channelMessage) return;
    const packetCopyKey = buildPacketCopyKey(channelMessage.channelIndex, channelMessage.senderTimestamp, channelMessage.text);
    const packetCopies = this.packetCopiesByKey.get(packetCopyKey) ?? { firstHeardMs: Date.now(), copies: [] };
    const routeText = decodedPacket.hopIds.join('');
    if (packetCopies.copies.some((copy) => copy.hopIds.join('') === routeText)) return;
    packetCopies.copies.push({ hopIdByteCount: decodedPacket.hopIdByteCount, hopIds: decodedPacket.hopIds, snr, rssi });
    this.packetCopiesByKey.set(packetCopyKey, packetCopies);

    const message = this.messageArchive.findMessageById(this.messageIdByPacketCopyKey.get(packetCopyKey));
    if (!message) return;
    const routes = this.listPacketCopiesSortedByHopCount(packetCopyKey);
    if (message.isOutgoing) {
      this.saveMessageAndSendUpdate({ ...message, routes, repeaterCount: routes.length, deliveryState: DELIVERY_STATE_HEARD_BY_REPEATERS });
    } else {
      this.saveMessageAndSendUpdate({ ...message, routes });
    }
  }

  listPacketCopiesSortedByHopCount(packetCopyKey) {
    return [...(this.packetCopiesByKey.get(packetCopyKey)?.copies ?? [])].sort((first, second) => first.hopIds.length - second.hopIds.length);
  }

  forgetOldPacketCopies() {
    const oldestKeptMs = Date.now() - PACKET_COPY_LIFETIME_MS;
    for (const [packetCopyKey, packetCopies] of this.packetCopiesByKey) {
      if (packetCopies.firstHeardMs >= oldestKeptMs) continue;
      this.packetCopiesByKey.delete(packetCopyKey);
      this.messageIdByPacketCopyKey.delete(packetCopyKey);
    }
  }

  // ---- Commands from the user interface ----

  createOutgoingMessage(conversationKey, text, recipientPublicKeyPrefix = null) {
    this.outgoingMessageCounter += 1;
    return {
      id: `o|${Date.now()}|${this.outgoingMessageCounter}`,
      radioPublicKeyPrefix: this.readConnectedRadioKeyPrefix(),
      conversationKey,
      text,
      senderName: this.companion?.name ?? 'Me',
      senderPublicKeyPrefix: recipientPublicKeyPrefix,
      isOutgoing: true,
      timestampMs: Date.now(),
      senderTimestamp: Math.floor(Date.now() / 1000),
      deliveryState: DELIVERY_STATE_SENDING,
      routes: [],
    };
  }

  async sendChannelMessage({ channelIndex, text }) {
    const message = this.createOutgoingMessage(buildChannelConversationKey(channelIndex), text);
    this.saveMessageAndSendUpdate(message);
    // Repeaters send back the packet with the sender name in front of the text. The key must match that packet.
    this.messageIdByPacketCopyKey.set(buildPacketCopyKey(channelIndex, message.senderTimestamp, `${message.senderName}${SENDER_SEPARATOR}${text}`), message.id);
    const repeaterCountersBeforeSend = this.canCheckOnwardRelayOfSentMessages() ? await this.onwardRelayCheck.readCountersBeforeSendOfMessage(message.id) : null;
    try {
      await this.radioLink.sendChannelMessage(channelIndex, message.senderTimestamp, text);
      const currentMessage = this.messageArchive.findMessageById(message.id);
      if (currentMessage.deliveryState === DELIVERY_STATE_SENDING) this.saveMessageAndSendUpdate({ ...currentMessage, deliveryState: DELIVERY_STATE_SENT });
      if (repeaterCountersBeforeSend) this.onwardRelayCheck.checkOnwardRelayAfterSendOfMessage(message.id, repeaterCountersBeforeSend);
    } catch (error) {
      this.onwardRelayCheck.stopCheckOfMessageThatWasNotSent(message.id);
      this.saveMessageAndSendUpdate({ ...this.messageArchive.findMessageById(message.id), deliveryState: DELIVERY_STATE_FAILED, failureReason: error?.message ?? String(error) });
    }
    return { messageId: message.id };
  }

  canCheckOnwardRelayOfSentMessages() {
    return this.settings.values.checkOnwardRelayOfSentMessages !== false && this.repeaterMonitor.canReadStatusNow();
  }

  saveOnwardRelayCheckStateInMessage(messageId, onwardRelay) {
    const message = this.messageArchive.findMessageById(messageId);
    if (message) this.saveMessageAndSendUpdate({ ...message, onwardRelay });
  }

  async sendDirectMessage({ publicKeyPrefix, text }) {
    if (!RECIPIENT_KEY_PREFIX_PATTERN.test(publicKeyPrefix ?? '')) throw new Error('The recipient is not valid');
    const recipient = this.contacts.find((contact) => contact.publicKey.startsWith(publicKeyPrefix.toLowerCase()));
    if (!recipient) throw new Error('The recipient is not a contact on the radio');
    const message = this.createOutgoingMessage(buildDirectConversationKey(recipient.publicKey), text, recipient.publicKey.slice(0, 12));
    message.recipientName = recipient.name;
    this.saveMessageAndSendUpdate(message);
    try {
      const { expectedAcknowledgementCode, estimatedTimeoutMs } = await this.radioLink.sendDirectMessage(recipient.publicKey, text);
      this.saveMessageAndSendUpdate({ ...message, deliveryState: DELIVERY_STATE_SENT, expectedAcknowledgementCode });
      setTimeout(() => {
        const currentMessage = this.messageArchive.findMessageById(message.id);
        if (currentMessage?.deliveryState === DELIVERY_STATE_SENT) this.saveMessageAndSendUpdate({ ...currentMessage, deliveryState: DELIVERY_STATE_UNCONFIRMED });
      }, Math.max(MINIMUM_ACKNOWLEDGEMENT_WAIT_MS, estimatedTimeoutMs * ACKNOWLEDGEMENT_WAIT_FACTOR));
    } catch (error) {
      this.saveMessageAndSendUpdate({ ...message, deliveryState: DELIVERY_STATE_FAILED, failureReason: error?.message ?? String(error) });
    }
    return { messageId: message.id };
  }

  markDirectMessageAsDelivered(acknowledgementCode) {
    const message = this.messageArchive.listMessagesOldestFirst().reverse().find((candidate) => candidate.isOutgoing && candidate.expectedAcknowledgementCode === acknowledgementCode);
    if (message && message.deliveryState !== DELIVERY_STATE_DELIVERED) this.saveMessageAndSendUpdate({ ...message, deliveryState: DELIVERY_STATE_DELIVERED });
  }

  // ---- Contacts ----

  // The radio saves an imported advert a moment after it accepts the command, so the contact list is read until it has the contact.
  async reloadContactsUntilRadioHasContact(publicKey) {
    for (let attempt = 0; attempt < CONTACT_RELOAD_ATTEMPTS_AFTER_ADD; attempt += 1) {
      await this.radioLink.reloadContacts();
      const savedContact = this.contacts.find((candidate) => candidate.publicKey === publicKey);
      if (savedContact) return savedContact;
      await new Promise((resolve) => setTimeout(resolve, WAIT_BETWEEN_CONTACT_RELOADS_MS));
    }
    throw new Error('The radio did not save the contact');
  }

  // Adds a person that the radio did not hear. This writes to the radio only; it sends nothing to the mesh.
  async addContactFromLinkOrPublicKey({ linkOrPublicKeyText, name }) {
    if (!this.isConnected) throw new Error('The companion radio is not connected');
    const contact = readContactFromLinkOrPublicKey(linkOrPublicKeyText);
    if (contact.publicKey === this.companion?.publicKey) throw new Error('This is the key of your own radio');
    const existingContact = this.contacts.find((candidate) => candidate.publicKey === contact.publicKey);
    if (existingContact) return { publicKey: existingContact.publicKey, name: existingContact.name, nodeType: existingContact.type, wasAlreadyContact: true };
    if (contact.source === CONTACT_SOURCE_ADVERT_PACKET) {
      await this.radioLink.importContactFromAdvertPacket(contact.advertPacketBytes).catch(() => { throw new Error('The radio refused the contact link'); });
    } else {
      const contactName = String(name ?? '').trim() || contact.name || contact.publicKey.slice(0, KEY_CHARACTERS_IN_PLACEHOLDER_NAME).toUpperCase();
      await this.radioLink.addContactWithoutKnownRoute({ publicKeyHex: contact.publicKey, name: shortenTextToByteCount(contactName, CONTACT_NAME_MAXIMUM_BYTES), nodeType: contact.nodeType })
        .catch(() => { throw new Error('The radio refused the contact. Its contact list can be full.'); });
    }
    const savedContact = await this.reloadContactsUntilRadioHasContact(contact.publicKey);
    return { publicKey: savedContact.publicKey, name: savedContact.name, nodeType: savedContact.type, wasAlreadyContact: false };
  }

  findFreeChannelSlotIndex() {
    const freeSlotIndex = this.listFreeChannelSlotIndexes()[0];
    if (freeSlotIndex === undefined) throw new Error('The radio has no free channel slot');
    return freeSlotIndex;
  }

  // The key of a hashtag channel comes from its name, so each node that uses the name can read the channel.
  async addHashtagChannel({ name }) {
    const channelName = name.startsWith('#') ? name : `#${name}`;
    if (!HASHTAG_NAME_PATTERN.test(channelName)) throw new Error('Use letters, digits, hyphens or underscores, 30 characters at most');
    const channelIndex = this.findFreeChannelSlotIndex();
    await this.radioLink.setChannel(channelIndex, channelName, createHash('sha256').update(channelName).digest().subarray(0, CHANNEL_KEY_BYTE_COUNT));
    return { channelIndex };
  }

  async addPrivateChannel({ name, secretHex }) {
    const channelName = String(name ?? '').trim();
    if (!channelName || channelName.startsWith('#')) throw new Error('Give a name that does not start with #');
    if (!SHARED_SECRET_PATTERN.test(secretHex ?? '')) throw new Error('The secret must be 32 hexadecimal characters');
    const channelIndex = this.findFreeChannelSlotIndex();
    await this.radioLink.setChannel(channelIndex, channelName, Buffer.from(secretHex, 'hex'));
    return { channelIndex };
  }

  async removeChannel({ channelIndex }) {
    if (!Number.isInteger(channelIndex) || channelIndex <= 0) throw new Error('The public channel cannot be removed');
    await this.radioLink.deleteChannel(channelIndex);
    return { channelIndex };
  }

  // ---- Firmware and setup of a radio ----

  // Reports what is on the selected port and which firmware fits it. It sends nothing to the mesh.
  async inspectRadioForSetup() {
    const release = await this.firmwareCatalog.loadLatestCompanionRelease();
    const companion = this.isConnected ? this.companion : null;
    const matchedBoard = companion ? this.firmwareCatalog.findBoardForDeviceModel(release, companion.deviceModel) : null;
    const installedFirmwareIsOfficial = Boolean(companion) && OFFICIAL_VERSION_PATTERN.test(companion.firmwareName ?? '');
    return {
      connection: this.buildConnectionState(),
      companion,
      matchedBoardId: matchedBoard?.boardId ?? null,
      installedFirmwareIsOfficial,
      installedFirmwareIsCurrent: installedFirmwareIsOfficial && companion.firmwareName.startsWith(release.version),
      release: { version: release.version, publishedAt: release.publishedAt, releasePageUrl: release.releasePageUrl },
      boards: release.boards.map((board) => ({ boardId: board.boardId, displayName: board.displayName, installMethod: board.installMethod, updateByteCount: board.updateFile.byteCount })),
    };
  }

  async listUf2BootloaderDrives() {
    return { drives: listUf2BootloaderDrives() };
  }

  async listRadioPresets() {
    return loadRadioPresets();
  }

  // A clean install erases the radio, also its identity and contacts. An update keeps them.
  async installFirmware({ boardId, isCleanInstall, uf2DrivePath }) {
    if (this.isInstallingFirmware) throw new Error('An installation is in progress');
    const release = await this.firmwareCatalog.loadLatestCompanionRelease();
    const board = release.boards.find((candidate) => candidate.boardId === boardId);
    if (!board) throw new Error('The firmware list has no such board');
    const connectionSettings = this.settings.values.connection;
    const reportProgress = (progress) => this.sendUpdate({ type: 'firmware-install-progress', progress });
    this.isInstallingFirmware = true;
    let hasDisconnectedRadioLink = false;
    try {
      reportProgress({ stage: INSTALL_STAGE_DOWNLOADING });
      const firmwareFile = isCleanInstall ? board.cleanInstallFile : board.updateFile;
      const firmwareBytes = await this.firmwareCatalog.downloadFirmwareFile(firmwareFile);
      if (board.installMethod === INSTALL_METHOD_UF2) {
        if (!uf2DrivePath) throw new Error('Select the drive of the board');
        hasDisconnectedRadioLink = true;
        this.radioLink.disconnect();
        reportProgress({ stage: INSTALL_STAGE_CONNECTING });
        installFirmwareOnUf2Drive({ drivePath: uf2DrivePath, firmwareBytes, firmwareFileName: firmwareFile.name });
      } else {
        if (connectionSettings?.kind !== 'serial') throw new Error('Select the USB port of the radio in the settings');
        const serialPortDetails = (await SerialPort.list()).find((port) => port.path === connectionSettings.serialPortPath);
        hasDisconnectedRadioLink = true;
        this.radioLink.disconnect();
        await new Promise((resolve) => setTimeout(resolve, WAIT_AFTER_RADIO_RESTART_MS));
        await installFirmwareOnEsp32({
          serialPort: { serialPortPath: connectionSettings.serialPortPath, usbVendorId: parseInt(serialPortDetails?.vendorId ?? '0', 16), usbProductId: parseInt(serialPortDetails?.productId ?? '0', 16) },
          firmwareBytes,
          flashAddress: isCleanInstall ? ESP32_FULL_IMAGE_FLASH_ADDRESS : ESP32_UPDATE_FLASH_ADDRESS,
          eraseWholeFlashFirst: Boolean(isCleanInstall),
          reportProgress,
        });
      }
      reportProgress({ stage: INSTALL_STAGE_DONE });
      return { installedVersion: release.version, boardId };
    } finally {
      this.isInstallingFirmware = false;
      if (connectionSettings && hasDisconnectedRadioLink) {
        await new Promise((resolve) => setTimeout(resolve, WAIT_AFTER_RADIO_RESTART_MS));
        this.radioLink.connectAndStayConnected(connectionSettings);
      }
    }
  }

  // Applies the settings that a new radio needs to join the local network.
  async applyRadioSetup({ name, radioSettings, hopIdByteCount, shouldSetClock, shouldSendAdvert }) {
    const appliedSteps = [];
    if (shouldSetClock) {
      await this.radioLink.setClockToComputerTime();
      appliedSteps.push('clock');
    }
    if (name !== undefined && name !== null) {
      const trimmedName = String(name).trim();
      if (!trimmedName || trimmedName.length > NODE_NAME_MAXIMUM_LENGTH) throw new Error(`Give a name of 1 to ${NODE_NAME_MAXIMUM_LENGTH} characters`);
      await this.radioLink.setAdvertisedName(trimmedName);
      appliedSteps.push('name');
    }
    if ([1, 2, 3].includes(hopIdByteCount)) {
      await this.radioLink.setHopIdByteCount(hopIdByteCount);
      appliedSteps.push('hop ID size');
    }
    if (radioSettings) {
      await this.radioLink.setRadioParameters(radioSettings);
      appliedSteps.push('radio settings');
    }
    if (shouldSendAdvert && !radioSettings) {
      await this.radioLink.sendAdvertToMesh();
      appliedSteps.push('advert');
    }
    // New radio settings apply after a restart.
    if (radioSettings) await this.radioLink.restartRadio();
    return { appliedSteps, radioRestarts: Boolean(radioSettings) };
  }

  async sendAdvertToMesh({ shouldRelayThroughRepeaters }) {
    if (!this.isConnected) throw new Error('The radio is not connected');
    await this.radioLink.sendAdvertToMesh({ shouldRelayThroughRepeaters: Boolean(shouldRelayThroughRepeaters) });
    return { sentAtMs: Date.now() };
  }

  // ---- Repeater of the user ----

  async logInToOwnRepeater({ password, shouldKeepPasswordAfterRestart }) {
    return this.repeaterMonitor.logInWithPassword({ password: password ?? '', shouldKeepPasswordAfterRestart });
  }

  async logOutOfOwnRepeater() {
    this.repeaterMonitor.forgetLoginAndValuesOfRepeater();
    return {};
  }

  // The read takes up to a minute. The result goes to the pages as updates, so the command does not wait for it.
  async readOwnRepeaterStatusNow() {
    if (!this.repeaterMonitor.canReadStatusNow()) throw new Error('Connect the radio and log in to the repeater first');
    this.repeaterMonitor.readStatusAndScheduleNextRead();
    return {};
  }

  // The search takes about 45 seconds. The result goes to the pages as updates, so the command does not wait for it.
  async searchForNeighboursOfOwnRepeater() {
    if (this.repeaterMonitor.isSearchingForNeighbours) throw new Error('A search is in progress');
    if (!this.repeaterMonitor.canSearchForNeighboursNow()) throw new Error('Log in to the repeater with the admin password first');
    this.repeaterMonitor.askRepeaterToFindNeighboursAndReadList();
    return {};
  }

  // A test sends packets on the mesh. The result goes to the pages as updates, so the command does not wait for it.
  async testReachOfOwnRepeaterToNeighbour({ neighbourPublicKeyPrefix }) {
    if (!this.isConnected) throw new Error('The radio is not connected');
    const repeaterPublicKey = this.findOwnRepeaterPublicKey();
    if (!repeaterPublicKey) throw new Error('The radio does not have your repeater as a contact');
    if (!NEIGHBOUR_KEY_PREFIX_PATTERN.test(neighbourPublicKeyPrefix ?? '')) throw new Error('The neighbour is not valid');
    if (this.repeaterReachTest.isTestRunning()) throw new Error('A test is in progress');
    this.repeaterReachTest.testReachFromRepeaterToNeighbour({ repeaterPublicKey, neighbourPublicKeyPrefix });
    return {};
  }

  // ---- Range of the radio ----

  // The search sends two small packets to the nodes in direct range. The result goes to the pages as updates.
  async searchForNodesInDirectRangeOfRadio() {
    if (!this.isConnected) throw new Error('The radio is not connected');
    if (this.radioRangeSearch.isSearching) throw new Error('A search is in progress');
    this.radioRangeSearch.findNodesInDirectRangeOfRadio();
    return {};
  }

  // ---- Public node map ----

  readPublicNodeDirectoryJsonText() {
    return this.publicNodeDirectory.buildJsonText();
  }

  listPositionsThatTheRadioKnows() {
    const positions = this.contacts.filter((contact) => Number.isFinite(contact.latitude) && Number.isFinite(contact.longitude)).map((contact) => ({ latitude: contact.latitude, longitude: contact.longitude }));
    if (Number.isFinite(this.companion?.advertisedLatitude) && Number.isFinite(this.companion?.advertisedLongitude)) positions.push({ latitude: this.companion.advertisedLatitude, longitude: this.companion.advertisedLongitude });
    return positions;
  }

  async downloadPublicNodeDirectoryWhenOutdated() {
    if (!this.settings.values.downloadPublicNodeMap || this.isDownloadingPublicNodeDirectory || Date.now() < this.publicNodeDirectoryDownloadNotBeforeMs) return;
    const shouldIncludePortugueseNodeNames = this.settings.values.regionalProfile === REGIONAL_PROFILE_PORTUGAL;
    if (!this.publicNodeDirectory.isOlderThanMaximumAge() && this.publicNodeDirectory.wasMadeForSameNetworkConventions(shouldIncludePortugueseNodeNames)) return;
    const knownPositions = this.listPositionsThatTheRadioKnows();
    if (knownPositions.length === 0) return;
    this.isDownloadingPublicNodeDirectory = true;
    try {
      await this.publicNodeDirectory.downloadNodesNearPositions({ knownPositions, shouldIncludePortugueseNodeNames });
      this.sendUpdate({ type: 'node-directory-changed' });
    } catch {
      // The map then shows only the nodes that the radio knows. The next download waits, so a failure is not repeated at each contact list.
      this.publicNodeDirectoryDownloadNotBeforeMs = Date.now() + WAIT_AFTER_FAILED_NODE_DIRECTORY_DOWNLOAD_MS;
    }
    this.isDownloadingPublicNodeDirectory = false;
  }

  async listSerialPorts() {
    const serialPorts = await SerialPort.list();
    return { serialPorts: serialPorts.map((port) => ({ path: port.path, description: [port.manufacturer, port.friendlyName].filter(Boolean).join(' '), usbVendorId: port.vendorId ?? null })) };
  }

  async saveSettingChanges(changes) {
    const connectionBefore = JSON.stringify(this.settings.values.connection);
    this.settings.applyChangesAndSave(changes ?? {});
    if (changes?.downloadPublicNodeMap !== undefined || changes?.regionalProfile !== undefined) this.publicNodeDirectoryDownloadNotBeforeMs = 0;
    this.sendUpdate({ type: 'settings-changed', settings: this.settings.values });
    this.giveOwnRepeaterAndConnectionStateToMonitor();
    if (!this.settings.values.downloadPublicNodeMap && this.publicNodeDirectory.directory.nodes.length > 0) {
      this.publicNodeDirectory.removeAllNodesAndCacheFile();
      this.sendUpdate({ type: 'node-directory-changed' });
    }
    this.downloadPublicNodeDirectoryWhenOutdated();
    if (JSON.stringify(this.settings.values.connection) !== connectionBefore) {
      this.connectionProblem = null;
      if (this.settings.values.connection) this.radioLink.connectAndStayConnected(this.settings.values.connection);
      else this.radioLink.disconnect();
      this.sendUpdate({ type: 'connection-changed', connection: this.buildConnectionState(), companion: this.companion });
    }
    return { settings: this.settings.values };
  }
}
