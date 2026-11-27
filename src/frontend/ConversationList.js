export const CONVERSATION_KIND_CHANNEL = 'channel';
export const CONVERSATION_KIND_DIRECT = 'direct';

export const DELIVERY_STATE_SENDING = 'sending';
export const DELIVERY_STATE_SENT = 'sent';
export const DELIVERY_STATE_HEARD_BY_REPEATERS = 'heard';
export const DELIVERY_STATE_DELIVERED = 'delivered';
export const DELIVERY_STATE_UNCONFIRMED = 'unconfirmed';
export const DELIVERY_STATE_FAILED = 'failed';

const STORAGE_KEY_OPEN_DIRECT_CONVERSATIONS = 'meshcore-desktop:open-direct-conversations';
const STORAGE_KEY_LAST_READ = 'meshcore-desktop:last-read';
const STORAGE_KEY_CLOSED_DIRECT_CONVERSATIONS = 'meshcore-desktop:closed-direct-conversations';

function readJsonFromLocalStorage(storageKey, fallbackValue) {
  try {
    const storedText = window.localStorage.getItem(storageKey);
    return storedText ? JSON.parse(storedText) : fallbackValue;
  } catch {
    return fallbackValue;
  }
}

function writeJsonToLocalStorage(storageKey, value) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    // The browser can refuse storage. The chat then works without saved state.
  }
}

// The chat shows conversations: one for each channel and one for each person. This class sorts the messages
// of the session into conversations and keeps what the user opened and read.
export class ConversationList extends EventTarget {
  constructor(meshClient) {
    super();
    this.meshClient = meshClient;
    this.conversationsByKey = new Map();
    this.locallyFailedMessages = [];
    this.openDirectConversations = readJsonFromLocalStorage(STORAGE_KEY_OPEN_DIRECT_CONVERSATIONS, {});
    this.lastReadMsByConversationKey = readJsonFromLocalStorage(STORAGE_KEY_LAST_READ, {});
    this.closedAtMsByPublicKeyPrefix = readJsonFromLocalStorage(STORAGE_KEY_CLOSED_DIRECT_CONVERSATIONS, {});
    this.rebuildConversationsFromSession = () => {
      this.rebuildConversations();
      this.dispatchEvent(new Event('conversations-changed'));
    };
  }

  startFollowingSession() {
    this.meshClient.addEventListener('changed', this.rebuildConversationsFromSession);
    this.rebuildConversations();
  }

  stopFollowingSession() {
    this.meshClient.removeEventListener('changed', this.rebuildConversationsFromSession);
  }

  rebuildConversations() {
    const conversationsByKey = new Map();
    for (const channel of this.meshClient.channels) {
      const key = `${CONVERSATION_KIND_CHANNEL}:${channel.channelIndex}`;
      conversationsByKey.set(key, { key, kind: CONVERSATION_KIND_CHANNEL, channelIndex: channel.channelIndex, title: channel.name || (channel.channelIndex === 0 ? 'Public' : `Channel ${channel.channelIndex}`), isConfiguredOnCompanion: true, messages: [] });
    }
    const findOrCreateDirectConversation = (publicKeyPrefix) => {
      const key = `${CONVERSATION_KIND_DIRECT}:${publicKeyPrefix}`;
      if (!conversationsByKey.has(key)) {
        const contact = this.meshClient.contactNodes.find((candidate) => candidate.publicKey.startsWith(publicKeyPrefix));
        conversationsByKey.set(key, { key, kind: CONVERSATION_KIND_DIRECT, publicKeyPrefix, title: contact?.name ?? this.openDirectConversations[publicKeyPrefix] ?? publicKeyPrefix.slice(0, 6).toUpperCase(), messages: [] });
      }
      return conversationsByKey.get(key);
    };
    for (const publicKeyPrefix of Object.keys(this.openDirectConversations)) findOrCreateDirectConversation(publicKeyPrefix);

    const messages = [...this.meshClient.listMessages(), ...this.locallyFailedMessages].sort((first, second) => first.timestampMs - second.timestampMs);
    for (const message of messages) {
      const [kind, target] = message.conversationKey.split(':');
      let conversation = conversationsByKey.get(message.conversationKey);
      if (!conversation && kind === CONVERSATION_KIND_DIRECT) conversation = findOrCreateDirectConversation(target);
      if (!conversation) {
        // The radio no longer has this channel, but its messages stay readable.
        conversation = { key: message.conversationKey, kind: CONVERSATION_KIND_CHANNEL, channelIndex: Number(target), title: `Channel ${target}`, isConfiguredOnCompanion: false, messages: [] };
        conversationsByKey.set(conversation.key, conversation);
      }
      conversation.messages.push({ ...message, identity: message.id });
    }
    // A closed conversation stays hidden until it gets a message that is newer than the time it was closed.
    for (const [key, conversation] of conversationsByKey) {
      if (conversation.kind !== CONVERSATION_KIND_DIRECT) continue;
      const closedAtMs = this.closedAtMsByPublicKeyPrefix[conversation.publicKeyPrefix];
      if (closedAtMs && (conversation.messages.at(-1)?.timestampMs ?? 0) <= closedAtMs) conversationsByKey.delete(key);
    }
    this.conversationsByKey = conversationsByKey;
  }

  listConversations() {
    const conversations = [...this.conversationsByKey.values()];
    const channels = conversations.filter((conversation) => conversation.kind === CONVERSATION_KIND_CHANNEL).sort((first, second) => first.channelIndex - second.channelIndex);
    const directConversations = conversations.filter((conversation) => conversation.kind === CONVERSATION_KIND_DIRECT).sort((first, second) => first.title.localeCompare(second.title));
    return [...channels, ...directConversations];
  }

  countUnreadMessages(conversationKey) {
    const conversation = this.conversationsByKey.get(conversationKey);
    if (!conversation) return 0;
    const lastReadMs = this.lastReadMsByConversationKey[conversationKey] ?? 0;
    return conversation.messages.filter((message) => !message.isOutgoing && message.timestampMs > lastReadMs).length;
  }

  markConversationAsRead(conversationKey) {
    const newestTimestampMs = this.conversationsByKey.get(conversationKey)?.messages.at(-1)?.timestampMs;
    if (!newestTimestampMs || (this.lastReadMsByConversationKey[conversationKey] ?? 0) >= newestTimestampMs) return;
    this.lastReadMsByConversationKey[conversationKey] = newestTimestampMs;
    writeJsonToLocalStorage(STORAGE_KEY_LAST_READ, this.lastReadMsByConversationKey);
    this.dispatchEvent(new Event('conversations-changed'));
  }

  openDirectConversation(publicKeyPrefix, contactName) {
    const prefix = publicKeyPrefix.toLowerCase().slice(0, 12);
    this.openDirectConversations[prefix] = contactName ?? prefix.slice(0, 6).toUpperCase();
    writeJsonToLocalStorage(STORAGE_KEY_OPEN_DIRECT_CONVERSATIONS, this.openDirectConversations);
    delete this.closedAtMsByPublicKeyPrefix[prefix];
    writeJsonToLocalStorage(STORAGE_KEY_CLOSED_DIRECT_CONVERSATIONS, this.closedAtMsByPublicKeyPrefix);
    this.rebuildConversationsFromSession();
    return this.conversationsByKey.get(`${CONVERSATION_KIND_DIRECT}:${prefix}`);
  }

  // The messages stay in the archive. The conversation comes back when it gets a new message.
  closeDirectConversation(conversationKey) {
    const conversation = this.conversationsByKey.get(conversationKey);
    if (conversation?.kind !== CONVERSATION_KIND_DIRECT) return;
    delete this.openDirectConversations[conversation.publicKeyPrefix];
    writeJsonToLocalStorage(STORAGE_KEY_OPEN_DIRECT_CONVERSATIONS, this.openDirectConversations);
    this.closedAtMsByPublicKeyPrefix[conversation.publicKeyPrefix] = Date.now();
    writeJsonToLocalStorage(STORAGE_KEY_CLOSED_DIRECT_CONVERSATIONS, this.closedAtMsByPublicKeyPrefix);
    this.rebuildConversationsFromSession();
  }

  async sendTextToConversation(conversationKey, text) {
    const conversation = this.conversationsByKey.get(conversationKey);
    if (!conversation || !text.trim()) return;
    try {
      if (conversation.kind === CONVERSATION_KIND_CHANNEL) await this.meshClient.runCommand('sendChannelMessage', { channelIndex: conversation.channelIndex, text });
      else await this.meshClient.runCommand('sendDirectMessage', { publicKeyPrefix: conversation.publicKeyPrefix, text });
    } catch (error) {
      // The backend did not accept the message, so it is not in the archive. The chat shows it as failed.
      this.locallyFailedMessages.push({ id: `local-failure:${Date.now()}`, conversationKey, text, senderName: this.meshClient.companion?.name ?? 'Me', isOutgoing: true, timestampMs: Date.now(), deliveryState: DELIVERY_STATE_FAILED, failureReason: error?.message ?? String(error), routes: [] });
      this.rebuildConversationsFromSession();
    }
  }
}
