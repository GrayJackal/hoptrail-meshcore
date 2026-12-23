import { DEFAULT_NODE_DIRECTORY_URL, sharedNodeDirectory } from './NodeDirectory.js';

const RECONNECT_DELAY_MS = 2000;
const STALE_ADVERT_AGE_MS = 12 * 60 * 60 * 1000;
const SESSION_SOCKET_PATH = '/session';
const SELECT_CONVERSATION_EVENT = 'hoptrail-select-conversation';

// The link from the page to the backend. It keeps a copy of the session state, reports each change with a
// "changed" event, and sends the commands of the user.
export class MeshClient extends EventTarget {
  constructor() {
    super();
    this.connection = { isConnected: false, problem: null, settings: null };
    this.companion = null;
    this.contacts = [];
    this.channels = [];
    this.freeChannelSlotIndexes = [];
    this.settings = {};
    this.messagesById = new Map();
    this.hasSnapshot = false;
    this.hasDesktopShell = false;
    this.repeaterMonitor = null;
    this.repeaterReachTest = null;
    this.radioRangeSearch = null;
    this.isBackendReachable = false;
    this.revision = 0;
    this.webSocket = null;
    this.pendingCommandsById = new Map();
    this.commandCounter = 0;
    this.cachedContactNodes = null;
  }

  connectToBackend() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const webSocket = new WebSocket(`${protocol}//${window.location.host}${SESSION_SOCKET_PATH}`);
    this.webSocket = webSocket;
    webSocket.addEventListener('open', () => {
      this.isBackendReachable = true;
      this.reportChange('backend');
    });
    webSocket.addEventListener('message', (event) => this.applyBackendUpdate(JSON.parse(event.data)));
    webSocket.addEventListener('close', () => {
      this.isBackendReachable = false;
      for (const pendingCommand of this.pendingCommandsById.values()) pendingCommand.reject(new Error('The connection to the app closed'));
      this.pendingCommandsById.clear();
      this.reportChange('backend');
      window.setTimeout(() => this.connectToBackend(), RECONNECT_DELAY_MS);
    });
  }

  reportChange(kind, detail = {}) {
    this.revision += 1;
    this.dispatchEvent(new CustomEvent('changed', { detail: { kind, ...detail } }));
  }

  applyBackendUpdate(update) {
    switch (update.type) {
      case 'snapshot':
        this.connection = update.snapshot.connection;
        this.companion = update.snapshot.companion;
        this.contacts = update.snapshot.contacts;
        this.channels = update.snapshot.channels;
        this.freeChannelSlotIndexes = update.snapshot.freeChannelSlotIndexes;
        this.settings = update.snapshot.settings;
        this.hasDesktopShell = Boolean(update.snapshot.hasDesktopShell);
        this.repeaterMonitor = update.snapshot.repeaterMonitor ?? null;
        this.repeaterReachTest = update.snapshot.repeaterReachTest ?? null;
        this.radioRangeSearch = update.snapshot.radioRangeSearch ?? null;
        this.messagesById = new Map(update.snapshot.messages.map((message) => [message.id, message]));
        this.cachedContactNodes = null;
        this.hasSnapshot = true;
        this.reportChange('snapshot');
        break;
      case 'connection-changed':
        this.connection = update.connection;
        this.companion = update.companion;
        this.reportChange('connection');
        break;
      case 'contacts-changed':
        this.contacts = update.contacts;
        this.cachedContactNodes = null;
        this.reportChange('contacts');
        break;
      case 'channels-changed':
        this.channels = update.channels;
        this.freeChannelSlotIndexes = update.freeChannelSlotIndexes;
        this.reportChange('channels');
        break;
      case 'settings-changed':
        this.settings = update.settings;
        this.reportChange('settings');
        break;
      case 'message-saved': {
        const isNewMessage = !this.messagesById.has(update.message.id);
        this.messagesById.set(update.message.id, update.message);
        this.reportChange('message', { message: update.message, isNewMessage });
        break;
      }
      case 'repeater-monitor-changed':
        this.repeaterMonitor = update.repeaterMonitor;
        this.reportChange('repeater-monitor');
        break;
      case 'repeater-reach-test-changed':
        this.repeaterReachTest = update.repeaterReachTest;
        this.reportChange('repeater-reach-test');
        break;
      case 'radio-range-search-changed':
        this.radioRangeSearch = update.radioRangeSearch;
        this.reportChange('radio-range-search');
        break;
      case 'node-directory-changed':
        sharedNodeDirectory.reloadFromUrl(DEFAULT_NODE_DIRECTORY_URL).then(() => this.reportChange('node-directory'));
        break;
      case 'firmware-install-progress':
        this.reportChange('firmware-install-progress', { progress: update.progress });
        break;
      // The desktop shell asks for a conversation when the user clicks a notification.
      case 'show-conversation':
        window.dispatchEvent(new CustomEvent(SELECT_CONVERSATION_EVENT, { detail: { conversationKey: update.conversationKey } }));
        break;
      case 'command-result': {
        const pendingCommand = this.pendingCommandsById.get(update.commandId);
        if (!pendingCommand) break;
        this.pendingCommandsById.delete(update.commandId);
        if (update.ok) pendingCommand.resolve(update.result);
        else pendingCommand.reject(new Error(update.error));
        break;
      }
      default:
        break;
    }
  }

  runCommand(name, parameters = {}) {
    if (!this.webSocket || this.webSocket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('The app is not reachable'));
    this.commandCounter += 1;
    const commandId = this.commandCounter;
    return new Promise((resolve, reject) => {
      this.pendingCommandsById.set(commandId, { resolve, reject });
      this.webSocket.send(JSON.stringify({ type: 'command', commandId, name, parameters }));
    });
  }

  listMessages() {
    return [...this.messagesById.values()];
  }

  // ---- State in the form that the map and the chat use ----

  get companionNode() {
    if (!this.companion) return null;
    const configuredPosition = this.settings.companionMapPosition;
    const hasConfiguredPosition = Number.isFinite(configuredPosition?.latitude) && Number.isFinite(configuredPosition?.longitude);
    return {
      publicKey: this.companion.publicKey,
      name: this.companion.name,
      isOnline: this.connection.isConnected,
      latitude: hasConfiguredPosition ? configuredPosition.latitude : this.companion.advertisedLatitude,
      longitude: hasConfiguredPosition ? configuredPosition.longitude : this.companion.advertisedLongitude,
      positionIsSetOnDashboard: hasConfiguredPosition,
      positionIsHomeLocation: false,
      frequencyMhz: this.companion.frequencyMhz,
      bandwidthKhz: this.companion.bandwidthKhz,
      spreadingFactor: this.companion.spreadingFactor,
      transmitPowerDbm: this.companion.transmitPowerDbm,
      deviceModel: this.companion.deviceModel,
      firmwareName: this.companion.firmwareName,
    };
  }

  get contactNodes() {
    if (!this.cachedContactNodes) {
      const nowMs = Date.now();
      this.cachedContactNodes = this.contacts.map((contact) => {
        const lastAdvertMs = contact.lastAdvertSeconds * 1000;
        return {
          publicKey: contact.publicKey,
          publicKeyPrefix: contact.publicKey.slice(0, 12),
          name: contact.name || contact.publicKey.slice(0, 6).toUpperCase(),
          type: contact.type,
          contactState: nowMs - lastAdvertMs < STALE_ADVERT_AGE_MS ? 'fresh' : 'stale',
          isSavedOnCompanion: true,
          latitude: contact.latitude,
          longitude: contact.longitude,
          lastAdvertMs,
          outPathLength: contact.routeHopCount,
          outPath: contact.routeHopIdsHex,
          outPathHashByteCount: contact.routeHopIdByteCount,
          advertPath: '',
          advertPathLength: null,
          advertPathHashByteCount: 1,
        };
      });
    }
    return this.cachedContactNodes;
  }
}

// The panels of the page share one link to the backend.
export const sharedMeshClient = new MeshClient();
