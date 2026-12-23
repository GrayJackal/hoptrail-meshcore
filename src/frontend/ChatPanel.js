import { LitElement, css, html, nothing } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import {
  mdiAccount, mdiAccountPlusOutline, mdiAlertCircleOutline, mdiArrowDown, mdiCardAccountDetailsOutline, mdiCheck, mdiCheckAll, mdiClockOutline, mdiClose, mdiContentCopy,
  mdiDiceMultipleOutline, mdiForumOutline, mdiLockOutline, mdiMagnify, mdiPlus, mdiPound, mdiRadioTower, mdiReply, mdiRoutes, mdiSend, mdiTransitConnectionVariant, renderIcon,
} from './dashboard-icons.js';
import { dashboardSharedStyles, followSystemDarkMode } from './dashboard-shared-styles.js';
import {
  CONVERSATION_KIND_CHANNEL, CONVERSATION_KIND_DIRECT, DELIVERY_STATE_DELIVERED, DELIVERY_STATE_FAILED, DELIVERY_STATE_HEARD_BY_REPEATERS,
  ConversationList, DELIVERY_STATE_SENDING, DELIVERY_STATE_SENT, DELIVERY_STATE_UNCONFIRMED,
} from './ConversationList.js';
import { sharedMeshClient } from './MeshClient.js';
import { NODE_TYPE_CLIENT } from './node-types.js';
import { HIDE_MESSAGE_ROUTE_EVENT, OPEN_DIRECT_CONVERSATION_EVENT, OPEN_OWN_CONTACT_EVENT, SELECT_CONVERSATION_EVENT, SHOW_MESSAGE_ROUTE_EVENT } from './dashboard-events.js';
import { describeHopMatch, listRelayCandidates, resolveHopIdsToRelayNodes } from './message-route-resolver.js';
import { DEFAULT_NODE_DIRECTORY_URL, sharedNodeDirectory } from './NodeDirectory.js';
import { buildInitials, calculateNameHue } from './name-avatar.js';
import {
  ONWARD_RELAY_CHECK_FAILED, ONWARD_RELAY_CHECK_RUNNING, ONWARD_RELAY_COUNTER_IS_FULL, ONWARD_RELAY_HEARD, ONWARD_RELAY_NOT_HEARD, ONWARD_RELAY_REPEATER_DID_NOT_SEND, ONWARD_RELAY_UNCLEAR,
} from './sent-message-summary.js';
import { formatSnr } from './signal-strength-scale.js';
import { formatClockTime, formatDayHeading, formatElapsedTimeSince } from './time-format.js';

const STORAGE_KEY_ACTIVE_CONVERSATION = 'hoptrail:active-conversation';
const DEFAULT_CONVERSATION_KEY = 'channel:0';
const MAXIMUM_MESSAGE_BYTES = 160;
const MESSAGE_GROUPING_WINDOW_MS = 5 * 60 * 1000;
const SCROLL_STICK_TO_BOTTOM_DISTANCE_PX = 90;
const HASHTAG_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,29}$/i;
const SHARED_SECRET_PATTERN = /^[0-9a-f]{32}$/i;
const PUBLIC_KEY_PATTERN = /^[0-9a-f]{64}$/i;
const CONTACT_NAME_MAXIMUM_LENGTH = 31;
const CONVERSATION_KEY_PREFIX_LENGTH = 12;
const SHOWN_CONTACT_KEY_LENGTH = 8;
const LONGEST_TIME_OF_ONWARD_RELAY_CHECK_MS = 2 * 60 * 1000;

const DIALOG_ADD_MENU = 'add-menu';
const DIALOG_HASHTAG_CHANNEL = 'hashtag-channel';
const DIALOG_PRIVATE_CHANNEL = 'private-channel';
const DIALOG_DIRECT_MESSAGE = 'direct-message';
const DIALOG_ADD_CONTACT = 'add-contact';

const MENTION_PATTERN = /@\[([^\]]+)\]/g;

const measureUtf8ByteLength = (text) => new TextEncoder().encode(text).length;

export class ChatPanel extends LitElement {
  static properties = {
    activeConversationKey: { state: true },
    conversationRevision: { state: true },
    draftText: { state: true },
    openDialog: { state: true },
    dialogError: { state: true },
    dialogIsBusy: { state: true },
    hashtagChannelName: { state: true },
    privateChannelName: { state: true },
    privateChannelSecret: { state: true },
    contactSearchText: { state: true },
    contactLinkOrPublicKeyText: { state: true },
    newContactName: { state: true },
    hasUnseenMessagesBelow: { state: true },
    replyTarget: { state: true },
    expandedRouteMessageIdentity: { state: true },
  };

  constructor() {
    super();
    this.conversationStore = new ConversationList(sharedMeshClient);
    this.activeConversationKey = window.localStorage?.getItem(STORAGE_KEY_ACTIVE_CONVERSATION) ?? DEFAULT_CONVERSATION_KEY;
    this.conversationRevision = 0;
    this.draftText = '';
    this.openDialog = null;
    this.dialogError = '';
    this.dialogIsBusy = false;
    this.hashtagChannelName = '';
    this.privateChannelName = '';
    this.privateChannelSecret = '';
    this.contactSearchText = '';
    this.contactLinkOrPublicKeyText = '';
    this.newContactName = '';
    this.hasUnseenMessagesBelow = false;
    this.replyTarget = null;
    this.expandedRouteMessageIdentity = null;
    this.collapseExpandedRouteMessage = () => { this.expandedRouteMessageIdentity = null; };
    this.companion = sharedMeshClient.companionNode;
    this.cardCreatedAtMs = Date.now();
    this.messageListIsPinnedToBottom = true;
    this.observedMessageList = null;
    this.messageListResizeObserver = new ResizeObserver(() => {
      if (this.messageListIsPinnedToBottom) this.scrollMessageListToBottom();
    });
    this.readCompanionAndRenderConversations = () => {
      this.companion = sharedMeshClient.companionNode;
      this.conversationRevision += 1;
    };
    this.showRequestedConversation = (event) => this.showConversationByKey(event.detail.conversationKey);
    this.openRequestedDirectConversation = (event) => this.openDirectConversationWithContact(event.detail.publicKeyPrefix, event.detail.name);
  }

  connectedCallback() {
    super.connectedCallback();
    this.stopFollowingDarkMode = followSystemDarkMode(this);
    this.conversationStore.addEventListener('conversations-changed', this.readCompanionAndRenderConversations);
    this.conversationStore.startFollowingSession();
    window.addEventListener(OPEN_DIRECT_CONVERSATION_EVENT, this.openRequestedDirectConversation);
    window.addEventListener(SELECT_CONVERSATION_EVENT, this.showRequestedConversation);
    window.addEventListener(HIDE_MESSAGE_ROUTE_EVENT, this.collapseExpandedRouteMessage);
    sharedNodeDirectory.loadFromUrl(DEFAULT_NODE_DIRECTORY_URL).then(() => this.requestUpdate());
    this.readCompanionAndRenderConversations();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.stopFollowingDarkMode?.();
    this.conversationStore.removeEventListener('conversations-changed', this.readCompanionAndRenderConversations);
    this.conversationStore.stopFollowingSession();
    window.removeEventListener(OPEN_DIRECT_CONVERSATION_EVENT, this.openRequestedDirectConversation);
    window.removeEventListener(SELECT_CONVERSATION_EVENT, this.showRequestedConversation);
    window.removeEventListener(HIDE_MESSAGE_ROUTE_EVENT, this.collapseExpandedRouteMessage);
    this.messageListResizeObserver.disconnect();
    this.observedMessageList = null;
  }

  // ---- Conversation selection ----

  findActiveConversation() {
    const conversations = this.conversationStore.listConversations();
    return conversations.find((conversation) => conversation.key === this.activeConversationKey) ?? conversations[0] ?? null;
  }

  selectConversation(conversationKey) {
    this.activeConversationKey = conversationKey;
    this.replyTarget = null;
    this.messageListIsPinnedToBottom = true;
    this.hasUnseenMessagesBelow = false;
    try {
      window.localStorage.setItem(STORAGE_KEY_ACTIVE_CONVERSATION, conversationKey);
    } catch {
      // The selection is not saved when the browser refuses storage.
    }
  }

  closeDirectConversation(conversationKey) {
    this.conversationStore.closeDirectConversation(conversationKey);
    if (this.activeConversationKey === conversationKey) this.selectConversation(DEFAULT_CONVERSATION_KEY);
  }

  showConversationByKey(conversationKey) {
    const [kind, target] = String(conversationKey).split(':');
    if (kind === CONVERSATION_KIND_DIRECT) this.openDirectConversationWithContact(target);
    else this.selectConversation(conversationKey);
  }

  openDirectConversationWithContact(publicKeyPrefix, contactName) {
    const contact = sharedMeshClient.contactNodes.find((candidate) => candidate.publicKey.startsWith(publicKeyPrefix.toLowerCase()));
    const conversation = this.conversationStore.openDirectConversation(publicKeyPrefix, contact?.name ?? contactName);
    this.selectConversation(conversation.key);
    this.closeDialog();
    this.updateComplete.then(() => this.renderRoot.querySelector('#composer-input')?.focus());
  }

  // ---- Message list scrolling ----

  isMessageListNearBottom() {
    const messageList = this.renderRoot?.querySelector('#message-list');
    if (!messageList) return true;
    return messageList.scrollHeight - messageList.scrollTop - messageList.clientHeight < SCROLL_STICK_TO_BOTTOM_DISTANCE_PX;
  }

  scrollMessageListToBottom(isSmooth = false) {
    const messageList = this.renderRoot.querySelector('#message-list');
    if (!messageList) return;
    this.messageListIsPinnedToBottom = true;
    messageList.scrollTo({ top: messageList.scrollHeight, behavior: isSmooth ? 'smooth' : 'auto' });
    this.hasUnseenMessagesBelow = false;
  }

  trackWhetherMessageListIsAtBottom() {
    this.messageListIsPinnedToBottom = this.isMessageListNearBottom();
    if (this.messageListIsPinnedToBottom) {
      this.hasUnseenMessagesBelow = false;
      const activeConversation = this.findActiveConversation();
      if (activeConversation) this.conversationStore.markConversationAsRead(activeConversation.key);
    }
  }

  updated(changedProperties) {
    const activeConversation = this.findActiveConversation();
    const messageList = this.renderRoot.querySelector('#message-list');
    if (messageList !== this.observedMessageList) {
      // Lit makes a new list element when the first conversation appears. A new list starts at the top.
      this.messageListResizeObserver.disconnect();
      if (messageList) this.messageListResizeObserver.observe(messageList);
      this.observedMessageList = messageList;
      this.messageListIsPinnedToBottom = true;
    }
    if (changedProperties.has('conversationRevision') || changedProperties.has('activeConversationKey')) {
      const newestMessageTimestampMs = activeConversation?.messages.at(-1)?.timestampMs ?? 0;
      const hasNewMessages = newestMessageTimestampMs > (this.lastRenderedNewestMessageMs ?? 0);
      this.lastRenderedNewestMessageMs = newestMessageTimestampMs;
      if (this.messageListIsPinnedToBottom) {
        this.scrollMessageListToBottom();
        if (activeConversation && document.visibilityState === 'visible') this.conversationStore.markConversationAsRead(activeConversation.key);
      } else if (hasNewMessages && !changedProperties.has('activeConversationKey')) {
        this.hasUnseenMessagesBelow = true;
      }
    }
  }

  // ---- Composer ----

  calculateDraftByteLimit(conversation) {
    if (conversation?.kind !== CONVERSATION_KIND_CHANNEL) return MAXIMUM_MESSAGE_BYTES;
    // A channel packet carries the sender name, a colon and a space before the text.
    return MAXIMUM_MESSAGE_BYTES - measureUtf8ByteLength(this.companion?.name ?? '') - 2;
  }

  storeDraftTextAndResizeInput(event) {
    this.draftText = event.target.value;
    event.target.style.height = 'auto';
    event.target.style.height = `${Math.min(event.target.scrollHeight, 132)}px`;
  }

  sendDraftOnEnterOrCancelReplyOnEscape(event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      this.sendDraftToActiveConversation();
    } else if (event.key === 'Escape' && this.replyTarget) {
      this.replyTarget = null;
    }
  }

  // ---- Message routes ----

  // A click on a message shows its route on the map and lists the hops under the message. A second click hides both.
  toggleRouteOfMessage(message) {
    if (this.expandedRouteMessageIdentity === message.identity) {
      window.dispatchEvent(new CustomEvent(HIDE_MESSAGE_ROUTE_EVENT));
      return;
    }
    this.expandedRouteMessageIdentity = message.identity;
    window.dispatchEvent(new CustomEvent(SHOW_MESSAGE_ROUTE_EVENT, { detail: { senderName: message.senderName, timestampMs: message.timestampMs, routes: message.routes } }));
  }

  toggleRouteOfClickedMessage(event, message) {
    const clickedAControl = event.composedPath().some((element) => element instanceof HTMLButtonElement || element instanceof HTMLAnchorElement);
    const isSelectingText = Boolean(window.getSelection?.()?.toString());
    if (!clickedAControl && !isSelectingText) this.toggleRouteOfMessage(message);
  }

  // MeshCore has no reply packet. The apps show a message that starts with @[Name] as a reply to that person.
  buildReplyPrefix() {
    return this.replyTarget ? `@[${this.replyTarget.senderName}] ` : '';
  }

  startReplyToMessage(message) {
    this.replyTarget = { senderName: message.senderName, text: message.text };
    this.updateComplete.then(() => this.renderRoot.querySelector('#composer-input')?.focus());
  }

  async sendDraftToActiveConversation(textOverride) {
    const conversation = this.findActiveConversation();
    const text = textOverride ?? (this.draftText.trim() ? `${this.buildReplyPrefix()}${this.draftText.trim()}` : '');
    if (!conversation || !text || measureUtf8ByteLength(text) > this.calculateDraftByteLimit(conversation)) return;
    if (textOverride === undefined) {
      this.replyTarget = null;
      this.draftText = '';
      const composerInput = this.renderRoot.querySelector('#composer-input');
      if (composerInput) composerInput.style.height = 'auto';
    }
    this.messageListIsPinnedToBottom = true;
    await this.conversationStore.sendTextToConversation(conversation.key, text);
  }

  // ---- Dialogs ----

  showDialog(dialogName) {
    this.openDialog = dialogName;
    this.dialogError = '';
    this.dialogIsBusy = false;
    if (dialogName === DIALOG_PRIVATE_CHANNEL && !this.privateChannelSecret) this.generatePrivateChannelSecret();
    this.updateComplete.then(() => this.renderRoot.querySelector('.dialog input')?.focus());
  }

  closeDialog() {
    this.openDialog = null;
    this.dialogError = '';
    this.dialogIsBusy = false;
  }

  generatePrivateChannelSecret() {
    this.privateChannelSecret = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  async copyPrivateChannelSecretToClipboard() {
    try {
      await navigator.clipboard.writeText(this.privateChannelSecret);
    } catch {
      this.dialogError = 'The browser did not allow the copy. Select the secret and copy it by hand.';
    }
  }

  // The backend selects the free channel slot on the radio.
  async runChannelDialogAction(commandName, parameters, clearDialogFields) {
    this.dialogIsBusy = true;
    this.dialogError = '';
    try {
      const { channelIndex } = await sharedMeshClient.runCommand(commandName, parameters);
      clearDialogFields();
      this.selectConversation(`channel:${channelIndex}`);
      this.closeDialog();
    } catch (error) {
      this.dialogError = `The radio did not save the channel: ${error?.message ?? error}`;
      this.dialogIsBusy = false;
    }
  }

  submitHashtagChannel(event) {
    event.preventDefault();
    const name = this.hashtagChannelName.trim().replace(/^#+/, '');
    if (!HASHTAG_NAME_PATTERN.test(name)) {
      this.dialogError = 'Use letters, digits, hyphens or underscores. The name has 30 characters at most.';
      return;
    }
    this.runChannelDialogAction('addHashtagChannel', { name: `#${name}` }, () => { this.hashtagChannelName = ''; });
  }

  submitPrivateChannel(event) {
    event.preventDefault();
    const name = this.privateChannelName.trim();
    if (!name || name.startsWith('#') || measureUtf8ByteLength(name) > 31) {
      this.dialogError = 'Give a name of 1 to 31 characters. It cannot start with #.';
      return;
    }
    if (!SHARED_SECRET_PATTERN.test(this.privateChannelSecret.trim())) {
      this.dialogError = 'The secret must be 32 hexadecimal characters.';
      return;
    }
    this.runChannelDialogAction('addPrivateChannel', { name, secretHex: this.privateChannelSecret.trim().toLowerCase() }, () => {
      this.privateChannelName = '';
      this.privateChannelSecret = '';
    });
  }

  // A public key alone gives no name, so the name field shows only for it.
  hasPublicKeyWithoutNameInContactField() {
    return PUBLIC_KEY_PATTERN.test(this.contactLinkOrPublicKeyText.replace(/\s+/g, ''));
  }

  async submitContactFromLinkOrPublicKey(event) {
    event.preventDefault();
    this.dialogIsBusy = true;
    this.dialogError = '';
    try {
      const contact = await sharedMeshClient.runCommand('addContactFromLinkOrPublicKey', {
        linkOrPublicKeyText: this.contactLinkOrPublicKeyText,
        name: this.hasPublicKeyWithoutNameInContactField() ? this.newContactName : '',
      });
      this.contactLinkOrPublicKeyText = '';
      this.newContactName = '';
      if (contact.nodeType === NODE_TYPE_CLIENT) this.openDirectConversationWithContact(contact.publicKey.slice(0, CONVERSATION_KEY_PREFIX_LENGTH), contact.name);
      else this.closeDialog();
    } catch (error) {
      this.dialogError = error?.message ?? String(error);
      this.dialogIsBusy = false;
    }
  }

  showOwnContact() {
    this.closeDialog();
    window.dispatchEvent(new CustomEvent(OPEN_OWN_CONTACT_EVENT));
  }

  // ---- Rendering ----

  render() {
    const conversations = this.conversationStore.listConversations();
    const activeConversation = this.findActiveConversation();
    return html`
      <div class="panel chat-panel">
        <header class="chat-header">
          <div class="chat-header__title">${renderIcon(mdiForumOutline, 20)}<span>Messages</span></div>
          <div class="chat-header__status" title=${this.companion?.isOnline ? 'The radio is connected' : 'The radio is not connected'}>
            <span class="status-dot" data-state=${this.companion?.isOnline ? 'online' : 'offline'}></span>
            <span>${this.companion ? (this.companion.isOnline ? 'Live' : 'Radio not connected') : 'No radio yet'}</span>
          </div>
        </header>
        <nav class="tabs" role="tablist">
          ${repeat(conversations, (conversation) => conversation.key, (conversation) => this.renderConversationTab(conversation, conversation.key === activeConversation?.key))}
          <button class="tab tab--add" title="Add a channel or start a direct message" @click=${() => this.showDialog(DIALOG_ADD_MENU)}>${renderIcon(mdiPlus, 18)}</button>
        </nav>
        ${activeConversation ? this.renderConversation(activeConversation) : html`<div class="empty-state"><div class="empty-state__title">Waiting for the radio</div><div class="empty-state__text">The chat starts when a MeshCore radio is connected.</div></div>`}
        ${this.openDialog ? this.renderDialog() : nothing}
      </div>
    `;
  }

  renderConversationTab(conversation, isActive) {
    const unreadCount = isActive ? 0 : this.conversationStore.countUnreadMessages(conversation.key);
    const isDirect = conversation.kind === CONVERSATION_KIND_DIRECT;
    const isHashtagOrPublic = !isDirect && (conversation.channelIndex === 0 || conversation.title.startsWith('#'));
    const tabLabel = isDirect ? conversation.title : conversation.title.replace(/^#/, '');
    return html`
      <button class="tab" role="tab" aria-selected=${isActive ? 'true' : 'false'} @click=${() => this.selectConversation(conversation.key)}>
        <span class="tab__icon">${renderIcon(isDirect ? mdiAccount : isHashtagOrPublic ? mdiPound : mdiLockOutline, 15)}</span>
        <span class="tab__label">${tabLabel}</span>
        ${unreadCount > 0 ? html`<span class="tab__badge">${unreadCount > 99 ? '99+' : unreadCount}</span>` : nothing}
      </button>
    `;
  }

  renderConversation(conversation) {
    const isDirect = conversation.kind === CONVERSATION_KIND_DIRECT;
    const byteLimit = this.calculateDraftByteLimit(conversation);
    const draftByteLength = measureUtf8ByteLength(`${this.buildReplyPrefix()}${this.draftText}`);
    const remainingBytes = byteLimit - draftByteLength;
    const canSend = this.draftText.trim().length > 0 && remainingBytes >= 0 && Boolean(this.companion?.isOnline);
    const subtitle = isDirect
      ? `Direct message · key ${conversation.publicKeyPrefix}`
      : conversation.channelIndex === 0 ? 'Public channel · every node in range can read it'
      : conversation.title.startsWith('#') ? 'Hashtag channel · open to every node that knows the name' : 'Private channel · only nodes with the secret can read it';
    return html`
      <div class="conversation-heading">
        <div class="conversation-heading__text">
          <div class="conversation-heading__title">${isDirect ? conversation.title : conversation.channelIndex === 0 ? '#Public' : conversation.title}</div>
          <div class="conversation-heading__subtitle">${subtitle}</div>
        </div>
        ${isDirect ? html`<button class="icon-button" title="Close this conversation" @click=${() => this.closeDirectConversation(conversation.key)}>${renderIcon(mdiClose, 18)}</button>` : nothing}
      </div>
      <div class="message-area">
        <div class="messages" id="message-list" @scroll=${this.trackWhetherMessageListIsAtBottom}>
          ${conversation.messages.length === 0 ? this.renderEmptyConversation(conversation) : this.renderMessages(conversation)}
        </div>
        ${this.hasUnseenMessagesBelow ? html`<button class="new-messages-pill" @click=${() => this.scrollMessageListToBottom(true)}>${renderIcon(mdiArrowDown, 16)}<span>New messages</span></button>` : nothing}
      </div>
      ${this.replyTarget ? html`
        <div class="reply-bar" style="--name-hue:${calculateNameHue(this.replyTarget.senderName)}">
          ${renderIcon(mdiReply, 18)}
          <div class="reply-bar__text">
            <div class="reply-bar__name">Replying to ${this.replyTarget.senderName}</div>
            <div class="reply-bar__quote">${this.replyTarget.text}</div>
          </div>
          <button class="icon-button" title="Cancel the reply" @click=${() => { this.replyTarget = null; }}>${renderIcon(mdiClose, 16)}</button>
        </div>` : nothing}
      <footer class="composer">
        <div class="composer__field">
          <textarea id="composer-input" rows="1" placeholder=${isDirect ? `Message ${conversation.title}` : `Message ${conversation.channelIndex === 0 ? '#Public' : conversation.title}`}
            .value=${this.draftText} @input=${this.storeDraftTextAndResizeInput} @keydown=${this.sendDraftOnEnterOrCancelReplyOnEscape}></textarea>
          <span class="composer__counter" data-level=${remainingBytes < 0 ? 'over' : remainingBytes < 25 ? 'near' : 'ok'}>${remainingBytes}</span>
        </div>
        <button class="send-button" ?disabled=${!canSend} title="Send" @click=${() => this.sendDraftToActiveConversation()}>${renderIcon(mdiSend, 20)}</button>
      </footer>
    `;
  }

  renderEmptyConversation(conversation) {
    return html`
      <div class="empty-state">
        <div class="empty-state__radar"><span></span><span></span><span></span>${renderIcon(mdiRadioTower, 30)}</div>
        <div class="empty-state__title">No messages yet</div>
        <div class="empty-state__text">${conversation.kind === CONVERSATION_KIND_DIRECT ? `Messages with ${conversation.title} appear here.` : 'Messages that the radio hears on this channel appear here.'}</div>
      </div>
    `;
  }

  renderMessages(conversation) {
    const locale = navigator.language;
    const rows = [];
    let previousMessage = null;
    for (const message of conversation.messages) {
      const startsNewDay = !previousMessage || new Date(previousMessage.timestampMs).toDateString() !== new Date(message.timestampMs).toDateString();
      if (startsNewDay) rows.push({ kind: 'day', key: `day:${new Date(message.timestampMs).toDateString()}`, label: formatDayHeading(message.timestampMs, locale) });
      const continuesGroup = !startsNewDay && previousMessage.senderName === message.senderName && previousMessage.isOutgoing === message.isOutgoing && message.timestampMs - previousMessage.timestampMs < MESSAGE_GROUPING_WINDOW_MS;
      rows.push({ kind: 'message', key: message.identity, message, continuesGroup });
      previousMessage = message;
    }
    return repeat(rows, (row) => row.key, (row) => (row.kind === 'day'
      ? html`<div class="day-separator"><span>${row.label}</span></div>`
      : this.renderMessageBubble(row.message, row.continuesGroup, conversation, locale)));
  }

  renderMessageBubble(message, continuesGroup, conversation, locale) {
    const isFresh = message.timestampMs > this.cardCreatedAtMs;
    const showsSender = !message.isOutgoing && !continuesGroup && conversation.kind === CONVERSATION_KIND_CHANNEL;
    const showsAvatar = !message.isOutgoing && conversation.kind === CONVERSATION_KIND_CHANNEL;
    const canReply = !message.isOutgoing && conversation.kind === CONVERSATION_KIND_CHANNEL && message.senderName && message.senderName !== 'Unknown';
    const hasRoutes = !message.isOutgoing && Array.isArray(message.routes) && message.routes.length > 0;
    const hopCount = Number.isFinite(message.hopCount) ? message.hopCount : hasRoutes ? message.routes[0].hopIds.length : Number.NaN;
    const hopLabel = !message.isOutgoing && Number.isFinite(hopCount) ? (hopCount === 0 ? 'direct' : `${hopCount} ${hopCount === 1 ? 'hop' : 'hops'}`) : '';
    const isRouteExpanded = hasRoutes && this.expandedRouteMessageIdentity === message.identity;
    const details = [];
    if (!message.isOutgoing && Number.isFinite(message.snr)) details.push(`SNR ${formatSnr(message.snr)}`);
    return html`
      <div class="message-row${message.isOutgoing ? ' message-row--outgoing' : ''}${continuesGroup ? ' message-row--grouped' : ''}${isFresh ? ' message-row--fresh' : ''}${hasRoutes ? ' message-row--has-route' : ''}${isRouteExpanded ? ' message-row--route-shown' : ''}" style="--name-hue:${calculateNameHue(message.senderName)}">
        ${showsAvatar ? html`<div class="avatar${continuesGroup ? ' avatar--hidden' : ''}">${buildInitials(message.senderName)}</div>` : nothing}
        <div class="bubble" @click=${hasRoutes ? (event) => this.toggleRouteOfClickedMessage(event, message) : undefined}>
          ${showsSender ? html`<button class="bubble__sender" title="Reply to ${message.senderName}" @click=${() => this.startReplyToMessage(message)}>${message.senderName}</button>` : nothing}
          <div class="bubble__text">${this.renderMessageTextWithMentions(message.text)}</div>
          <div class="bubble__meta">
            <span title=${new Date(message.timestampMs).toLocaleString(locale)}>${formatClockTime(message.timestampMs, locale)}</span>
            ${hasRoutes
              ? html`<button class="bubble__chip bubble__chip--route" aria-expanded=${isRouteExpanded ? 'true' : 'false'} title="Show the route of this message on the map" @click=${() => this.toggleRouteOfMessage(message)}>${renderIcon(mdiRoutes, 12)}${hopLabel}</button>`
              : hopLabel ? html`<span class="bubble__chip">${hopLabel}</span>` : nothing}
            ${details.map((detail) => html`<span class="bubble__chip">${detail}</span>`)}
            ${message.isOutgoing ? this.renderDeliveryState(message, conversation) : nothing}
            ${message.isOutgoing ? this.renderOnwardRelayResult(message) : nothing}
          </div>
          ${message.deliveryState === DELIVERY_STATE_FAILED ? html`
            <div class="bubble__failure">
              <span>${message.failureReason ?? 'The message was not sent.'}</span>
              <button @click=${() => this.sendDraftToActiveConversation(message.text)}>Send again</button>
            </div>` : nothing}
          ${isRouteExpanded ? this.renderMessageRouteDetail(message) : nothing}
        </div>
        ${canReply ? html`<button class="reply-button" title="Reply to ${message.senderName}" @click=${() => this.startReplyToMessage(message)}>${renderIcon(mdiReply, 16)}</button>` : nothing}
      </div>
    `;
  }

  renderMessageRouteDetail(message) {
    const relayCandidates = listRelayCandidates(sharedMeshClient.contactNodes, sharedNodeDirectory);
    const shownRoutes = message.routes.slice(0, 3);
    return html`
      <div class="route-detail">
        ${shownRoutes.map((route, index) => {
          const hops = resolveHopIdsToRelayNodes(route.hopIds, this.companion, relayCandidates);
          return html`
            <div class="route-copy">
              <div class="route-copy__label">${shownRoutes.length > 1 ? `Copy ${index + 1}` : 'Route'}${Number.isFinite(route.snr) ? html`<span class="route-copy__snr">SNR ${formatSnr(route.snr)}</span>` : nothing}</div>
              <div class="route-copy__hops">
                <span class="route-hop route-hop--end">${message.senderName}</span>
                ${hops.map((hop) => html`<span class="route-hop__arrow">\u203a</span><span class="route-hop${hop.relayNode ? '' : ' route-hop--unknown'}" title=${describeHopMatch(hop)}>${hop.relayNode?.name ?? hop.hopId.toUpperCase()}</span>`)}
                <span class="route-hop__arrow">\u203a</span><span class="route-hop route-hop--end">${this.companion?.name ?? 'Base'}</span>
              </div>
              ${hops.length === 0 ? html`<div class="route-copy__note">Heard directly, with no repeater between.</div>` : nothing}
            </div>
          `;
        })}
      </div>
    `;
  }

  // MeshCore apps write a mention as @[Name].
  renderMessageTextWithMentions(text) {
    const parts = [];
    let lastIndex = 0;
    for (const match of text.matchAll(MENTION_PATTERN)) {
      if (match.index > lastIndex) parts.push(text.slice(lastIndex, match.index));
      parts.push(html`<span class="mention${match[1] === this.companion?.name ? ' mention--me' : ''}">@${match[1]}</span>`);
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < text.length) parts.push(text.slice(lastIndex));
    return parts;
  }

  renderDeliveryState(message, conversation) {
    switch (message.deliveryState) {
      case DELIVERY_STATE_SENDING:
        return html`<span class="delivery delivery--sending" title="Sending"><i></i><i></i><i></i></span>`;
      case DELIVERY_STATE_HEARD_BY_REPEATERS:
        return html`<span class="delivery delivery--heard" title="Repeaters that relayed the message">${renderIcon(mdiRadioTower, 13)}${message.repeaterCount}</span>`;
      case DELIVERY_STATE_DELIVERED:
        return html`<span class="delivery delivery--delivered" title="The recipient confirmed the message">${renderIcon(mdiCheckAll, 15)}</span>`;
      case DELIVERY_STATE_UNCONFIRMED:
        return html`<span class="delivery delivery--unconfirmed" title="No confirmation arrived">${renderIcon(mdiClockOutline, 13)}</span>`;
      case DELIVERY_STATE_FAILED:
        return html`<span class="delivery delivery--failed" title="Not sent">${renderIcon(mdiAlertCircleOutline, 14)}</span>`;
      case DELIVERY_STATE_SENT:
        return html`<span class="delivery" title=${conversation.kind === CONVERSATION_KIND_CHANNEL && message.isCollectingRepeats === false && message.repeaterCount === 0 ? 'Sent. No repeater was heard to relay it.' : 'Sent'}>${renderIcon(mdiCheck, 15)}</span>`;
      default:
        return nothing;
    }
  }

  renderOnwardRelayResult(message) {
    const onwardRelay = message.onwardRelay;
    if (!onwardRelay || message.deliveryState === DELIVERY_STATE_FAILED) return nothing;
    const renderResult = (modifier, valueText, explanation) => html`<span class="onward onward--${modifier}" title=${explanation}>${renderIcon(mdiTransitConnectionVariant, 12)}${valueText}</span>`;
    switch (onwardRelay.outcome) {
      case ONWARD_RELAY_CHECK_RUNNING:
        // A check that the app did not finish, for example at a restart, shows no result.
        return Date.now() - message.timestampMs < LONGEST_TIME_OF_ONWARD_RELAY_CHECK_MS ? renderResult('running', '…', 'Your repeater listens for a repeat by a neighbour.') : nothing;
      case ONWARD_RELAY_HEARD:
        return renderResult('heard', onwardRelay.repeatCount, `Your repeater heard ${onwardRelay.repeatCount} ${onwardRelay.repeatCount === 1 ? 'repeat' : 'repeats'} by its neighbours.`);
      case ONWARD_RELAY_NOT_HEARD:
        return renderResult('not-heard', '0', 'Your repeater sent the message. It heard no repeat by a neighbour.');
      case ONWARD_RELAY_REPEATER_DID_NOT_SEND:
        return renderResult('not-sent', '×', 'Your repeater did not send the message on.');
      case ONWARD_RELAY_UNCLEAR:
        return renderResult('unclear', '?', 'Other packets arrived at the same time, so the result is not clear.');
      case ONWARD_RELAY_COUNTER_IS_FULL:
        return renderResult('unclear', '–', 'The duplicate counter of your repeater is full. A restart of the repeater sets it to zero.');
      case ONWARD_RELAY_CHECK_FAILED:
        return renderResult('unclear', '–', 'Your repeater did not answer the check.');
      default:
        return nothing;
    }
  }

  renderDialog() {
    const freeSlotIndex = sharedMeshClient.freeChannelSlotIndexes[0];
    let title = 'New conversation';
    let body = nothing;
    if (this.openDialog === DIALOG_ADD_MENU) {
      body = html`
        <div class="choice-list">
          <button class="choice" @click=${() => this.showDialog(DIALOG_DIRECT_MESSAGE)}>
            <span class="choice__icon">${renderIcon(mdiAccountPlusOutline, 22)}</span>
            <span><span class="choice__title">Direct message</span><span class="choice__text">Write to one person. Only that person can read it.</span></span>
          </button>
          <button class="choice" @click=${() => this.showDialog(DIALOG_HASHTAG_CHANNEL)}>
            <span class="choice__icon">${renderIcon(mdiPound, 22)}</span>
            <span><span class="choice__title">Hashtag channel</span><span class="choice__text">Join a channel by its name, for example #lisboa.</span></span>
          </button>
          <button class="choice" @click=${() => this.showDialog(DIALOG_PRIVATE_CHANNEL)}>
            <span class="choice__icon">${renderIcon(mdiLockOutline, 22)}</span>
            <span><span class="choice__title">Private channel</span><span class="choice__text">A group with a shared secret.</span></span>
          </button>
        </div>

      `;
    } else if (this.openDialog === DIALOG_HASHTAG_CHANNEL) {
      title = 'Join a hashtag channel';
      body = html`
        <form class="dialog__form" @submit=${this.submitHashtagChannel}>
          <label class="field"><span class="field__label">Channel name</span>
            <span class="field__input field__input--prefixed"><span class="field__prefix">#</span><input type="text" autocomplete="off" maxlength="31" placeholder="lisboa" .value=${this.hashtagChannelName} @input=${(event) => { this.hashtagChannelName = event.target.value.replace(/^#+/, ''); }} /></span>
          </label>
          <p class="dialog__note">Every node that uses the same name shares the channel. The name is case-sensitive. ${freeSlotIndex === undefined ? 'The radio has no free slot.' : `The channel goes in slot ${freeSlotIndex} of the companion.`}</p>
          ${this.renderDialogActions('Join channel')}
        </form>
      `;
    } else if (this.openDialog === DIALOG_PRIVATE_CHANNEL) {
      title = 'Create or join a private channel';
      body = html`
        <form class="dialog__form" @submit=${this.submitPrivateChannel}>
          <label class="field"><span class="field__label">Channel name</span>
            <span class="field__input"><input type="text" autocomplete="off" maxlength="31" placeholder="Family" .value=${this.privateChannelName} @input=${(event) => { this.privateChannelName = event.target.value; }} /></span>
          </label>
          <label class="field"><span class="field__label">Shared secret (32 hexadecimal characters)</span>
            <span class="field__input field__input--with-actions">
              <input class="monospace" type="text" autocomplete="off" spellcheck="false" maxlength="32" .value=${this.privateChannelSecret} @input=${(event) => { this.privateChannelSecret = event.target.value.trim(); }} />
              <button type="button" class="icon-button" title="Make a new random secret" @click=${this.generatePrivateChannelSecret}>${renderIcon(mdiDiceMultipleOutline, 18)}</button>
              <button type="button" class="icon-button" title="Copy the secret" @click=${this.copyPrivateChannelSecretToClipboard}>${renderIcon(mdiContentCopy, 17)}</button>
            </span>
          </label>
          <p class="dialog__note">To join an existing channel, paste its secret. To create a channel, keep the random secret and give it to each member in a secure way. ${freeSlotIndex === undefined ? 'The radio has no free slot.' : `The channel goes in slot ${freeSlotIndex}.`}</p>
          ${this.renderDialogActions('Save channel')}
        </form>
      `;
    } else if (this.openDialog === DIALOG_DIRECT_MESSAGE) {
      title = 'New direct message';
      body = this.renderDirectMessageContactPicker();
    } else if (this.openDialog === DIALOG_ADD_CONTACT) {
      title = 'Add a person';
      body = html`
        <form class="dialog__form" @submit=${this.submitContactFromLinkOrPublicKey}>
          <label class="field"><span class="field__label">Contact link or public key</span>
            <span class="field__input"><input type="text" class="monospace" autocomplete="off" spellcheck="false" placeholder="meshcore://…" .value=${this.contactLinkOrPublicKeyText} @input=${(event) => { this.contactLinkOrPublicKeyText = event.target.value; }} /></span>
          </label>
          ${this.hasPublicKeyWithoutNameInContactField() ? html`
            <label class="field"><span class="field__label">Name</span>
              <span class="field__input"><input type="text" autocomplete="off" maxlength=${CONTACT_NAME_MAXIMUM_LENGTH} .value=${this.newContactName} @input=${(event) => { this.newContactName = event.target.value; }} /></span>
            </label>` : nothing}
          <p class="dialog__note">The person also needs the contact of your radio. <button type="button" class="link-button" @click=${this.showOwnContact}>Show your contact</button></p>
          ${this.renderDialogActions('Add person', DIALOG_DIRECT_MESSAGE)}
        </form>
      `;
    }
    return html`
      <div class="dialog-backdrop" @click=${(event) => { if (event.target === event.currentTarget) this.closeDialog(); }}>
        <div class="dialog" role="dialog" aria-label=${title}>
          <header class="dialog__header"><span>${title}</span><button class="icon-button" title="Close" @click=${this.closeDialog}>${renderIcon(mdiClose, 18)}</button></header>
          ${body}
          ${this.dialogError ? html`<p class="dialog__error">${this.dialogError}</p>` : nothing}
        </div>
      </div>
    `;
  }

  renderDialogActions(submitLabel, dialogNameForBackButton = DIALOG_ADD_MENU) {
    return html`
      <div class="dialog__actions">
        <button type="button" class="text-button" @click=${() => this.showDialog(dialogNameForBackButton)}>Back</button>
        <button type="submit" class="primary-button" ?disabled=${this.dialogIsBusy}>${this.dialogIsBusy ? 'Saving…' : submitLabel}</button>
      </div>
    `;
  }

  renderDirectMessageContactPicker() {
    const searchText = this.contactSearchText.trim().toLowerCase();
    const clientContacts = sharedMeshClient.contactNodes
      .filter((contact) => contact.type === NODE_TYPE_CLIENT && (!searchText || contact.name.toLowerCase().includes(searchText) || contact.publicKey.startsWith(searchText)))
      .sort((first, second) => Number(second.isSavedOnCompanion) - Number(first.isSavedOnCompanion) || (second.lastAdvertMs || 0) - (first.lastAdvertMs || 0));
    return html`
      <label class="field"><span class="field__input field__input--prefixed"><span class="field__prefix">${renderIcon(mdiMagnify, 18)}</span><input type="search" autocomplete="off" placeholder="Search by name or key" .value=${this.contactSearchText} @input=${(event) => { this.contactSearchText = event.target.value; }} /></span></label>
      <div class="contact-list">
        ${clientContacts.length === 0 ? html`<p class="dialog__note">${searchText ? 'No person matches the search.' : 'The companion has not heard a person yet. A person appears here after the companion hears their advert.'}</p>` : nothing}
        ${repeat(clientContacts, (contact) => contact.publicKey, (contact) => html`
          <button class="contact" ?disabled=${this.dialogIsBusy} style="--name-hue:${calculateNameHue(contact.name)}" @click=${() => this.openDirectConversationWithContact(contact.publicKeyPrefix, contact.name)}>
            <span class="avatar">${buildInitials(contact.name)}</span>
            <span class="contact__text"><span class="contact__name">${contact.name}</span><span class="contact__detail">Key ${contact.publicKey.slice(0, SHOWN_CONTACT_KEY_LENGTH)} · ${contact.isSavedOnCompanion ? 'Saved contact' : 'Heard only · the companion saves it first'} · ${contact.lastAdvertMs > 0 ? `advert ${formatElapsedTimeSince(contact.lastAdvertMs)}` : 'no advert heard yet'}</span></span>
          </button>
        `)}
      </div>
      <div class="dialog__actions">
        <button type="button" class="text-button" @click=${() => this.showDialog(DIALOG_ADD_MENU)}>Back</button>
        <button type="button" class="outline-button" @click=${() => this.showDialog(DIALOG_ADD_CONTACT)}>${renderIcon(mdiCardAccountDetailsOutline, 16)}Add a person by link or key</button>
      </div>
    `;
  }

  static styles = [
    dashboardSharedStyles,
    css`
      :host {
        display: block;
        height: 100%;
        min-height: 480px;
        --name-lightness: 38%;
      }
      :host([dark]) {
        --name-lightness: 72%;
      }
      .chat-panel {
        position: relative;
        height: 100%;
        min-height: inherit;
        display: flex;
        flex-direction: column;
      }
      .chat-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 14px 16px 6px;
      }
      .chat-header__title {
        display: flex;
        align-items: center;
        gap: 9px;
        font-size: 16px;
        font-weight: 650;
      }
      .chat-header__title .icon {
        color: var(--mesh-accent-text);
      }
      .chat-header__status {
        display: flex;
        align-items: center;
        gap: 7px;
        font-size: 12px;
        color: var(--mesh-text-muted);
      }
      .tabs {
        display: flex;
        gap: 6px;
        padding: 8px 12px 10px;
        overflow-x: auto;
        scrollbar-width: none;
        border-bottom: 1px solid var(--mesh-border);
      }
      .tabs::-webkit-scrollbar { display: none; }
      .tab {
        flex: none;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        max-width: 190px;
        padding: 7px 12px;
        border-radius: 999px;
        border: 1px solid var(--mesh-border);
        background: transparent;
        color: var(--mesh-text-muted);
        font-size: 13px;
        font-weight: 550;
        cursor: pointer;
        transition: background 0.2s, color 0.2s, border-color 0.2s, transform 0.2s var(--mesh-ease-out);
        -webkit-tap-highlight-color: transparent;
      }
      .tab:hover { color: var(--mesh-text); transform: translateY(-1px); }
      .tab[aria-selected='true'] {
        background: linear-gradient(135deg, color-mix(in srgb, var(--mesh-accent) 26%, transparent), color-mix(in srgb, var(--mesh-accent-secondary) 22%, transparent));
        border-color: color-mix(in srgb, var(--mesh-accent) 60%, transparent);
        color: var(--mesh-text);
      }
      .tab__icon { opacity: 0.8; display: grid; }
      .tab__label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .tab__badge {
        min-width: 18px;
        height: 18px;
        padding: 0 5px;
        border-radius: 9px;
        background: var(--mesh-accent);
        color: var(--mesh-on-accent);
        font-size: 11px;
        font-weight: 700;
        display: grid;
        place-items: center;
        animation: badge-pop 0.35s var(--mesh-ease-out);
      }
      @keyframes badge-pop { from { transform: scale(0); } }
      .tab--add { padding: 7px 9px; border-style: dashed; }
      .conversation-heading {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 16px;
      }
      .conversation-heading__title { font-size: 15px; font-weight: 650; }
      .conversation-heading__subtitle { font-size: 11.5px; color: var(--mesh-text-muted); margin-top: 1px; }
      .message-area {
        position: relative;
        flex: 1;
        min-height: 0;
      }
      .messages {
        height: 100%;
        overflow-y: auto;
        padding: 6px 14px 14px;
        display: flex;
        flex-direction: column;
        gap: 3px;
        scrollbar-width: thin;
        scrollbar-color: var(--mesh-border) transparent;
        overscroll-behavior: contain;
      }
      .day-separator {
        display: flex;
        justify-content: center;
        margin: 12px 0 8px;
      }
      .day-separator span {
        font-size: 11px;
        font-weight: 600;
        color: var(--mesh-text-muted);
        background: var(--mesh-surface-raised);
        border: 1px solid var(--mesh-border);
        padding: 3px 10px;
        border-radius: 999px;
      }
      .message-row {
        display: flex;
        align-items: flex-end;
        gap: 8px;
        margin-top: 8px;
        max-width: 100%;
      }
      .message-row--grouped { margin-top: 0; }
      .message-row--outgoing { justify-content: flex-end; }
      .message-row--fresh { animation: message-in 0.38s var(--mesh-ease-out) both; }
      @keyframes message-in {
        from { opacity: 0; transform: translateY(12px) scale(0.97); }
        to { opacity: 1; transform: none; }
      }
      .avatar {
        flex: none;
        width: 30px;
        height: 30px;
        border-radius: 50%;
        display: grid;
        place-items: center;
        font-size: 11px;
        font-weight: 700;
        color: #fff;
        background: linear-gradient(135deg, hsl(var(--name-hue) 70% 48%), hsl(calc(var(--name-hue) + 40) 70% 38%));
        box-shadow: 0 3px 8px -3px hsl(var(--name-hue) 70% 30%);
      }
      .avatar--hidden { visibility: hidden; height: 0; }
      .bubble {
        max-width: min(78%, 520px);
        padding: 8px 12px 6px;
        border-radius: 18px 18px 18px 6px;
        background: var(--mesh-surface-raised);
        border: 1px solid var(--mesh-border);
        overflow-wrap: anywhere;
      }
      .message-row--grouped .bubble { border-radius: 6px 18px 18px 6px; }
      .message-row--outgoing .bubble {
        border-radius: 18px 18px 6px 18px;
        background: linear-gradient(135deg, color-mix(in srgb, var(--mesh-accent) 88%, #000 0%), color-mix(in srgb, var(--mesh-accent-secondary) 85%, var(--mesh-accent)));
        border-color: transparent;
        color: var(--mesh-on-accent);
      }
      .message-row--outgoing.message-row--grouped .bubble { border-radius: 18px 6px 6px 18px; }
      .reply-button {
        flex: none;
        align-self: center;
        width: 28px;
        height: 28px;
        display: grid;
        place-items: center;
        border-radius: 50%;
        border: 1px solid var(--mesh-border);
        background: var(--mesh-surface-raised);
        color: var(--mesh-text-muted);
        cursor: pointer;
        opacity: 0;
        transform: translateX(-6px);
        transition: opacity 0.18s, transform 0.18s var(--mesh-ease-out), color 0.18s, border-color 0.18s;
      }
      .message-row:hover .reply-button, .reply-button:focus-visible {
        opacity: 1;
        transform: none;
      }
      .reply-button:hover {
        color: var(--mesh-accent-text);
        border-color: color-mix(in srgb, var(--mesh-accent) 60%, transparent);
      }
      @media (hover: none) {
        .reply-button { opacity: 0.7; transform: none; }
      }
      .reply-bar {
        display: flex;
        align-items: center;
        gap: 10px;
        margin: 0 12px;
        padding: 7px 8px 7px 12px;
        border-radius: 12px 12px 0 0;
        border: 1px solid var(--mesh-border);
        border-bottom: none;
        border-left: 3px solid hsl(var(--name-hue) 70% 55%);
        background: var(--mesh-surface-raised);
        animation: reply-bar-in 0.24s var(--mesh-ease-out);
      }
      .reply-bar > .icon { color: var(--mesh-accent-text); }
      @keyframes reply-bar-in {
        from { opacity: 0; transform: translateY(8px); }
      }
      .reply-bar__text { flex: 1; min-width: 0; }
      .reply-bar__name { font-size: 12px; font-weight: 650; color: hsl(var(--name-hue) 75% var(--name-lightness)); }
      .reply-bar__quote { font-size: 12px; color: var(--mesh-text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .reply-bar .icon-button { width: 28px; height: 28px; border-radius: 9px; }
      .bubble__sender {
        display: block;
        padding: 0;
        border: none;
        background: none;
        cursor: pointer;
        text-align: left;
        font-size: 12px;
        font-weight: 700;
        color: hsl(var(--name-hue) 75% var(--name-lightness));
        margin-bottom: 2px;
      }
      .bubble__text {
        font-size: 14px;
        line-height: 1.4;
        white-space: pre-wrap;
      }
      .message-row--has-route .bubble {
        cursor: pointer;
        transition: border-color 0.2s, box-shadow 0.2s;
      }
      .message-row--route-shown .bubble {
        border-color: #f0abfc;
        box-shadow: 0 0 0 3px color-mix(in srgb, #f0abfc 20%, transparent);
      }
      .message-row--has-route:hover .bubble {
        border-color: color-mix(in srgb, #f0abfc 70%, transparent);
        box-shadow: 0 0 0 3px color-mix(in srgb, #f0abfc 14%, transparent);
      }
      .bubble__chip--route {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        border: 1px solid color-mix(in srgb, #f0abfc 45%, transparent);
        background: color-mix(in srgb, #f0abfc 14%, transparent);
        color: inherit;
        font-size: inherit;
        font-variant-numeric: inherit;
        cursor: pointer;
        transition: background 0.18s, border-color 0.18s;
      }
      .bubble__chip--route:hover, .bubble__chip--route[aria-expanded='true'] {
        background: color-mix(in srgb, #f0abfc 28%, transparent);
        border-color: #f0abfc;
      }
      .route-detail {
        margin-top: 8px;
        padding-top: 8px;
        border-top: 1px solid var(--mesh-border);
        display: grid;
        gap: 8px;
        animation: route-detail-in 0.26s var(--mesh-ease-out);
      }
      @keyframes route-detail-in {
        from { opacity: 0; transform: translateY(-4px); }
      }
      .route-copy__label {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 10px;
        font-weight: 650;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: var(--mesh-text-muted);
        margin-bottom: 4px;
      }
      .route-copy__snr { text-transform: none; letter-spacing: 0; font-variant-numeric: tabular-nums; }
      .route-copy__hops {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
        font-size: 11.5px;
      }
      .route-copy__note { font-size: 11px; color: var(--mesh-text-muted); margin-top: 3px; }
      .route-hop {
        padding: 2px 7px;
        border-radius: 999px;
        background: color-mix(in srgb, #f0abfc 16%, transparent);
        border: 1px solid color-mix(in srgb, #f0abfc 40%, transparent);
      }
      .route-hop--end {
        background: color-mix(in srgb, var(--mesh-text) 7%, transparent);
        border-color: var(--mesh-border);
      }
      .route-hop--unknown { font-family: ui-monospace, monospace; opacity: 0.75; }
      .route-hop__arrow { color: var(--mesh-text-muted); }
      .mention {
        font-weight: 650;
        color: var(--mesh-accent-text);
        background: color-mix(in srgb, var(--mesh-accent) 14%, transparent);
        border-radius: 6px;
        padding: 0 4px;
      }
      .mention--me {
        color: var(--mesh-on-accent);
        background: var(--mesh-accent);
      }
      .message-row--outgoing .mention {
        color: inherit;
        background: color-mix(in srgb, var(--mesh-on-accent) 16%, transparent);
      }
      .bubble__meta {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 3px;
        font-size: 10.5px;
        color: var(--mesh-text-muted);
        font-variant-numeric: tabular-nums;
      }
      .message-row--outgoing .bubble__meta { color: color-mix(in srgb, var(--mesh-on-accent) 72%, transparent); }
      .bubble__chip {
        padding: 1px 6px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--mesh-text) 8%, transparent);
      }
      .delivery {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        font-weight: 700;
      }
      .delivery--failed { color: #7f1d1d; }
      .onward {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        padding: 1px 6px;
        border-radius: 999px;
        font-weight: 700;
        color: #ffffff;
        background: #64748b;
      }
      .onward--heard { background: #15803d; }
      .onward--not-heard { background: #b45309; }
      .onward--not-sent { background: #b91c1c; }
      .onward--running { animation: onward-listening 1.2s ease-in-out infinite; }
      @keyframes onward-listening {
        0%, 100% { opacity: 0.55; }
        50% { opacity: 1; }
      }
      .delivery--sending { gap: 3px; }
      .delivery--sending i {
        width: 4px;
        height: 4px;
        border-radius: 50%;
        background: currentColor;
        animation: sending-dot 1s ease-in-out infinite;
      }
      .delivery--sending i:nth-child(2) { animation-delay: 0.15s; }
      .delivery--sending i:nth-child(3) { animation-delay: 0.3s; }
      @keyframes sending-dot {
        0%, 100% { opacity: 0.3; transform: translateY(0); }
        50% { opacity: 1; transform: translateY(-2px); }
      }
      .bubble__failure {
        margin-top: 6px;
        padding-top: 6px;
        border-top: 1px solid color-mix(in srgb, var(--mesh-on-accent) 25%, transparent);
        font-size: 11.5px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }
      .bubble__failure button {
        border: 1px solid currentColor;
        background: transparent;
        border-radius: 999px;
        padding: 2px 9px;
        font-size: 11px;
        font-weight: 650;
        cursor: pointer;
      }
      .new-messages-pill {
        position: absolute;
        left: 50%;
        bottom: 12px;
        transform: translateX(-50%);
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 7px 14px;
        border-radius: 999px;
        border: none;
        background: var(--mesh-accent);
        color: var(--mesh-on-accent);
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        box-shadow: 0 10px 24px -8px color-mix(in srgb, var(--mesh-accent) 80%, transparent);
        animation: pill-in 0.3s var(--mesh-ease-out);
      }
      @keyframes pill-in { from { opacity: 0; transform: translate(-50%, 10px); } }
      .empty-state {
        margin: auto;
        text-align: center;
        padding: 30px 20px;
        color: var(--mesh-text-muted);
      }
      .empty-state__radar {
        position: relative;
        width: 92px;
        height: 92px;
        margin: 0 auto 16px;
        display: grid;
        place-items: center;
        color: var(--mesh-accent-text);
      }
      .empty-state__radar span {
        position: absolute;
        inset: 0;
        border-radius: 50%;
        border: 1.5px solid var(--mesh-accent);
        opacity: 0;
        animation: radar-ring 3s ease-out infinite;
      }
      .empty-state__radar span:nth-child(2) { animation-delay: 1s; }
      .empty-state__radar span:nth-child(3) { animation-delay: 2s; }
      @keyframes radar-ring {
        0% { transform: scale(0.35); opacity: 0.8; }
        100% { transform: scale(1); opacity: 0; }
      }
      .empty-state__title { font-size: 15px; font-weight: 650; color: var(--mesh-text); }
      .empty-state__text { font-size: 12.5px; margin-top: 4px; }
      .composer {
        display: flex;
        align-items: flex-end;
        gap: 10px;
        padding: 10px 12px 12px;
        border-top: 1px solid var(--mesh-border);
      }
      .composer__field {
        position: relative;
        flex: 1;
        display: flex;
        align-items: flex-end;
        background: var(--mesh-surface-sunken);
        border: 1px solid var(--mesh-border);
        border-radius: 20px;
        transition: border-color 0.2s, box-shadow 0.2s;
      }
      .composer__field:focus-within {
        border-color: color-mix(in srgb, var(--mesh-accent) 70%, transparent);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--mesh-accent) 18%, transparent);
      }
      textarea {
        flex: 1;
        resize: none;
        border: none;
        outline: none;
        background: transparent;
        color: var(--mesh-text);
        font: inherit;
        font-size: 14px;
        line-height: 1.4;
        padding: 10px 4px 10px 14px;
        max-height: 132px;
      }
      textarea::placeholder { color: var(--mesh-text-muted); }
      textarea:focus-visible, .field__input input:focus-visible { outline: none; }
      .composer__counter {
        padding: 0 12px 11px 4px;
        font-size: 11px;
        font-variant-numeric: tabular-nums;
        color: var(--mesh-text-muted);
      }
      .composer__counter[data-level='near'] { color: var(--mesh-warning); }
      .composer__counter[data-level='over'] { color: var(--mesh-danger); font-weight: 700; }
      .send-button {
        flex: none;
        width: 44px;
        height: 44px;
        border-radius: 50%;
        border: none;
        display: grid;
        place-items: center;
        background: linear-gradient(135deg, var(--mesh-accent), var(--mesh-accent-secondary));
        color: var(--mesh-on-accent);
        cursor: pointer;
        box-shadow: 0 10px 22px -10px color-mix(in srgb, var(--mesh-accent) 90%, transparent);
        transition: transform 0.2s var(--mesh-ease-out), filter 0.2s, opacity 0.2s;
      }
      .send-button:hover:not(:disabled) { transform: translateY(-2px) rotate(-8deg); filter: brightness(1.08); }
      .send-button:active:not(:disabled) { transform: scale(0.9); }
      .send-button:disabled { opacity: 0.35; cursor: default; box-shadow: none; }

      /* Dialogs */
      .dialog-backdrop {
        position: absolute;
        inset: 0;
        z-index: 10;
        display: flex;
        align-items: flex-end;
        justify-content: center;
        background: color-mix(in srgb, #020617 55%, transparent);
        backdrop-filter: blur(4px);
        animation: backdrop-in 0.2s ease-out;
        border-radius: inherit;
      }
      @keyframes backdrop-in { from { opacity: 0; } }
      .dialog {
        width: 100%;
        max-height: 88%;
        overflow-y: auto;
        background: var(--mesh-surface);
        border-top: 1px solid var(--mesh-border);
        border-radius: 22px 22px 0 0;
        padding: 14px 16px 18px;
        animation: dialog-rise 0.34s var(--mesh-ease-out);
      }
      @keyframes dialog-rise { from { transform: translateY(100%); } }
      .dialog__header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 16px;
        font-weight: 650;
        margin-bottom: 12px;
      }
      .dialog__form { display: grid; gap: 12px; }
      .dialog__note { font-size: 12px; color: var(--mesh-text-muted); margin: 0; line-height: 1.45; }
      .dialog__error {
        margin: 12px 0 0;
        padding: 9px 12px;
        border-radius: 12px;
        font-size: 12.5px;
        background: color-mix(in srgb, var(--mesh-danger) 14%, transparent);
        border: 1px solid color-mix(in srgb, var(--mesh-danger) 45%, transparent);
      }
      .dialog__actions { display: flex; justify-content: space-between; gap: 10px; margin-top: 4px; }
      .choice-list { display: grid; gap: 8px; }
      .choice {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 12px;
        text-align: left;
        border-radius: var(--mesh-radius-medium);
        border: 1px solid var(--mesh-border);
        background: var(--mesh-surface-raised);
        cursor: pointer;
        transition: transform 0.2s var(--mesh-ease-out), border-color 0.2s;
      }
      .choice:hover:not(:disabled) { transform: translateX(3px); border-color: color-mix(in srgb, var(--mesh-accent) 60%, transparent); }
      .choice:disabled { opacity: 0.45; cursor: default; }
      .choice__icon {
        flex: none;
        width: 40px;
        height: 40px;
        border-radius: 12px;
        display: grid;
        place-items: center;
        color: var(--mesh-accent-text);
        background: color-mix(in srgb, var(--mesh-accent) 15%, transparent);
      }
      .choice__title { display: block; font-size: 14px; font-weight: 650; }
      .choice__text { display: block; font-size: 12px; color: var(--mesh-text-muted); margin-top: 1px; }
      .field { display: grid; gap: 6px; }
      .field__label { font-size: 12px; font-weight: 600; color: var(--mesh-text-muted); }
      .field__input {
        display: flex;
        align-items: center;
        gap: 6px;
        background: var(--mesh-surface-sunken);
        border: 1px solid var(--mesh-border);
        border-radius: 12px;
        padding: 0 6px 0 12px;
        transition: border-color 0.2s, box-shadow 0.2s;
      }
      .field__input:focus-within {
        border-color: color-mix(in srgb, var(--mesh-accent) 70%, transparent);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--mesh-accent) 18%, transparent);
      }
      .field__prefix { color: var(--mesh-text-muted); font-weight: 700; display: grid; }
      .field__input input {
        flex: 1;
        min-width: 0;
        border: none;
        outline: none;
        background: transparent;
        color: var(--mesh-text);
        font: inherit;
        font-size: 14px;
        padding: 11px 0;
      }
      .field__input--with-actions { padding-right: 5px; }
      .field__input--with-actions .icon-button { width: 32px; height: 32px; border-radius: 10px; }
      .monospace { font-family: ui-monospace, 'SF Mono', Consolas, monospace !important; font-size: 12.5px !important; letter-spacing: 0.02em; }
      .primary-button {
        border: none;
        border-radius: 12px;
        padding: 10px 18px;
        font-weight: 650;
        background: linear-gradient(135deg, var(--mesh-accent), var(--mesh-accent-secondary));
        color: var(--mesh-on-accent);
        cursor: pointer;
        transition: transform 0.18s var(--mesh-ease-out), filter 0.18s;
      }
      .primary-button:hover:not(:disabled) { filter: brightness(1.08); transform: translateY(-1px); }
      .primary-button:disabled { opacity: 0.5; cursor: default; }
      .text-button {
        border: none;
        background: transparent;
        color: var(--mesh-text-muted);
        font-weight: 600;
        padding: 10px 8px;
        cursor: pointer;
        border-radius: 10px;
      }
      .text-button:hover { color: var(--mesh-text); }
      .outline-button {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        border: 1px solid var(--mesh-border);
        border-radius: 12px;
        padding: 8px 13px;
        font-size: 13px;
        font-weight: 600;
        background: transparent;
        color: var(--mesh-text);
        cursor: pointer;
      }
      .outline-button:hover { border-color: color-mix(in srgb, var(--mesh-accent) 60%, transparent); }
      .link-button { border: none; background: transparent; padding: 0; font: inherit; font-weight: 600; color: var(--mesh-accent-text); cursor: pointer; text-decoration: underline; }
      .contact-list {
        display: grid;
        gap: 6px;
        max-height: 300px;
        overflow-y: auto;
        margin: 10px 0 12px;
      }
      .contact {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 10px;
        border-radius: 12px;
        border: 1px solid transparent;
        background: transparent;
        text-align: left;
        cursor: pointer;
        transition: background 0.18s, border-color 0.18s;
      }
      .contact:hover:not(:disabled) { background: var(--mesh-surface-raised); border-color: var(--mesh-border); }
      .contact:disabled { opacity: 0.45; cursor: default; }
      .contact__name { display: block; font-size: 14px; font-weight: 600; }
      .contact__detail { display: block; font-size: 11.5px; color: var(--mesh-text-muted); }
    `,
  ];
}
