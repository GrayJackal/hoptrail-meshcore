import { LitElement, css, html, nothing } from 'lit';
import {
  mdiAccessPoint, mdiAccountGroupOutline, mdiAntenna, mdiArrowLeft, mdiBattery, mdiBatteryLow, mdiBatteryMedium, mdiBroadcast, mdiBullhornOutline, mdiCardAccountDetailsOutline, mdiCheckAll, mdiChevronRight, mdiCogOutline,
  mdiEarHearing, mdiKeyVariant, mdiPound, mdiRadioHandheld, mdiRadioTower, mdiSineWave, mdiThermometer, mdiTimerOutline, mdiTransitConnectionVariant, mdiWaveform, renderIcon,
} from './dashboard-icons.js';
import { OPEN_OWN_CONTACT_EVENT, OPEN_RADIO_CHOOSER_EVENT, OPEN_REPEATER_MONITOR_EVENT, OPEN_SETTINGS_EVENT } from './dashboard-events.js';
import { dashboardSharedStyles, followSystemDarkMode } from './dashboard-shared-styles.js';
import { sharedMeshClient } from './MeshClient.js';
import { MessageRouteIndex } from './MessageRouteIndex.js';
import { NODE_TYPE_REPEATER } from './node-types.js';
import { DEFAULT_NODE_DIRECTORY_URL, sharedNodeDirectory } from './NodeDirectory.js';
import {
  BATTERY_LEVEL_GOOD, BATTERY_LEVEL_LOW, BATTERY_LEVEL_MEDIUM, estimateLithiumCellChargePercent, findBatteryLevel, findFirstTemperatureReading, formatAirTimeShare,
  formatBatteryVoltage, formatSensorReading, formatUptime, hasBatteryReading,
} from './repeater-status-format.js';
import { summarizeConfirmationOfSentMessages, summarizeOnwardRelayOfSentMessages } from './sent-message-summary.js';
import { calculateSignalHealthPercentage, findHealthColor, findSignalQualityForSnr, formatSnr } from './signal-strength-scale.js';
import { formatElapsedTimeSince } from './time-format.js';

const ELAPSED_TIME_REFRESH_INTERVAL_MS = 30000;
const ADVERT_RESULT_SHOW_TIME_MS = 4000;
const SENT_MESSAGE_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
const DIRECT_ROUTE_HOP_COUNT = 0;
const BATTERY_ICON_AND_COLOR_BY_LEVEL = {
  [BATTERY_LEVEL_GOOD]: { iconPath: mdiBattery, color: 'var(--mesh-success)' },
  [BATTERY_LEVEL_MEDIUM]: { iconPath: mdiBatteryMedium, color: 'var(--mesh-warning)' },
  [BATTERY_LEVEL_LOW]: { iconPath: mdiBatteryLow, color: 'var(--mesh-danger)' },
};

export class StatusHeader extends LitElement {
  static properties = {
    sessionRevision: { state: true },
    clockTick: { state: true },
    showsAdvertMenu: { state: true },
    isSendingAdvert: { state: true },
    advertResultText: { state: true },
  };

  constructor() {
    super();
    this.sessionRevision = 0;
    this.clockTick = 0;
    this.messageRouteIndex = new MessageRouteIndex();
    this.showsAdvertMenu = false;
    this.isSendingAdvert = false;
    this.advertResultText = '';
    this.advertResultTimer = null;
    this.applySessionChangeToView = () => { this.sessionRevision = sharedMeshClient.revision; };
    this.closeAdvertMenuOnClickOutside = (event) => {
      if (!event.composedPath().some((element) => element.classList?.contains('advert'))) this.showsAdvertMenu = false;
    };
  }

  connectedCallback() {
    super.connectedCallback();
    this.stopFollowingDarkMode = followSystemDarkMode(this);
    sharedMeshClient.addEventListener('changed', this.applySessionChangeToView);
    sharedNodeDirectory.loadFromUrl(DEFAULT_NODE_DIRECTORY_URL).then(() => this.requestUpdate());
    this.elapsedTimeRefreshTimer = window.setInterval(() => { this.clockTick += 1; }, ELAPSED_TIME_REFRESH_INTERVAL_MS);
    window.addEventListener('pointerdown', this.closeAdvertMenuOnClickOutside);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.stopFollowingDarkMode?.();
    sharedMeshClient.removeEventListener('changed', this.applySessionChangeToView);
    window.clearInterval(this.elapsedTimeRefreshTimer);
    window.clearTimeout(this.advertResultTimer);
    window.removeEventListener('pointerdown', this.closeAdvertMenuOnClickOutside);
  }

  openSettings() {
    window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT));
  }

  openRadioChooser() {
    window.dispatchEvent(new CustomEvent(OPEN_RADIO_CHOOSER_EVENT));
  }

  openRepeaterMonitor() {
    window.dispatchEvent(new CustomEvent(OPEN_REPEATER_MONITOR_EVENT));
  }

  openOwnContact() {
    window.dispatchEvent(new CustomEvent(OPEN_OWN_CONTACT_EVENT));
  }

  async sendAdvertToMesh(shouldRelayThroughRepeaters) {
    this.showsAdvertMenu = false;
    this.isSendingAdvert = true;
    try {
      await sharedMeshClient.runCommand('sendAdvertToMesh', { shouldRelayThroughRepeaters });
      this.advertResultText = shouldRelayThroughRepeaters ? 'Advert sent to the mesh' : 'Advert sent to the nodes in range';
    } catch (error) {
      this.advertResultText = `The advert was not sent: ${error?.message ?? error}`;
    }
    this.isSendingAdvert = false;
    window.clearTimeout(this.advertResultTimer);
    this.advertResultTimer = window.setTimeout(() => { this.advertResultText = ''; }, ADVERT_RESULT_SHOW_TIME_MS);
  }

  renderAdvertButtonAndMenu(isConnected) {
    const hasStoredPosition = Number.isFinite(sharedMeshClient.companion?.advertisedLatitude) && Number.isFinite(sharedMeshClient.companion?.advertisedLongitude);
    return html`
      <div class="advert">
        <button class="advert__button" ?disabled=${!isConnected || this.isSendingAdvert} aria-expanded=${this.showsAdvertMenu ? 'true' : 'false'} title="Tell the mesh that this radio is here" @click=${() => { this.showsAdvertMenu = !this.showsAdvertMenu; }}>${renderIcon(mdiBullhornOutline, 17)}${this.isSendingAdvert ? 'Sending\u2026' : 'Advertise'}</button>
        ${this.advertResultText ? html`<div class="advert__result" role="status">${this.advertResultText}</div>` : nothing}
        ${this.showsAdvertMenu ? html`
          <div class="advert__menu" role="menu">
            <button role="menuitem" @click=${() => this.sendAdvertToMesh(false)}><b>To the nodes in range</b><small>Not relayed.</small></button>
            <button role="menuitem" @click=${() => this.sendAdvertToMesh(true)}><b>To the whole mesh</b><small>Relayed by the repeaters.</small></button>
            <p>Sends the name${hasStoredPosition ? ' and the stored position' : ''} of the radio.</p>
          </div>` : nothing}
      </div>
    `;
  }

  findOwnRepeater() {
    const repeaterPrefix = (sharedMeshClient.settings.ownRepeaterPublicKeyPrefix ?? '').toLowerCase();
    if (!repeaterPrefix) return null;
    const contact = sharedMeshClient.contactNodes.find((candidate) => candidate.publicKey.startsWith(repeaterPrefix));
    const directoryNode = sharedNodeDirectory.findNodeByPublicKeyPrefix(repeaterPrefix);
    return {
      publicKey: contact?.publicKey ?? directoryNode?.publicKey ?? repeaterPrefix,
      name: contact?.name ?? directoryNode?.name ?? repeaterPrefix.slice(0, 6).toUpperCase(),
      lastAdvertMs: contact?.lastAdvertMs,
      isInDirectRangeOfRadio: contact?.outPathLength === DIRECT_ROUTE_HOP_COUNT,
    };
  }

  render() {
    const companion = sharedMeshClient.companionNode;
    const connection = sharedMeshClient.connection;
    const radioPreset = companion ? `${companion.frequencyMhz.toFixed(3)} MHz · ${companion.bandwidthKhz} kHz · SF${companion.spreadingFactor}` : 'No radio connected yet';
    const repeaterCount = sharedMeshClient.contactNodes.filter((contact) => contact.type === NODE_TYPE_REPEATER).length;
    const connectionState = connection.isConnected ? 'online' : connection.settings ? 'offline' : 'pending';
    return html`
      <div class="panel status-panel">
        <div class="aurora" aria-hidden="true"></div>
        <section class="brand">
          <button class="icon-button" title="Back to the radios" @click=${this.openRadioChooser}>${renderIcon(mdiArrowLeft, 20)}</button>
          <div class="brand__beacon"><span></span><span></span><span></span>${renderIcon(mdiAntenna, 26)}</div>
          <div>
            <h1 class="brand__title">HopTrail</h1>
            <div class="brand__subtitle">${radioPreset}</div>
          </div>
        </section>
        <section class="block">
          <div class="block__heading">
            <span class="block__kicker">${renderIcon(mdiRadioHandheld, 14)}Radio</span>
            <span class="block__name">${companion?.name ?? 'Not set up'}</span>
            <span class="state-pill" data-state=${connectionState}><span class="status-dot" data-state=${connectionState}></span>${connection.isConnected ? 'Connected' : connection.settings ? 'Not connected' : 'No radio chosen'}</span>
            ${connection.isConnected ? nothing : html`<button class="chip chip--action" @click=${this.openRadioChooser}>Choose a radio</button>`}
          </div>
          <div class="chips">
            ${companion?.deviceModel ? html`<span class="chip">${companion.deviceModel}</span>` : nothing}
            ${companion ? html`<span class="chip">${renderIcon(mdiAccessPoint, 13)}${companion.transmitPowerDbm} dBm</span>` : nothing}
            <span class="chip">${renderIcon(mdiAccountGroupOutline, 13)}${sharedMeshClient.contactNodes.length} contacts · ${repeaterCount} repeaters</span>
            <span class="chip">${renderIcon(mdiPound, 13)}${sharedMeshClient.channels.length} channels</span>
            ${this.renderConfirmedMessagesChip()}
            ${companion ? html`<button class="chip chip--button" title="Show the key and the contact link of this radio" @click=${this.openOwnContact}>${renderIcon(mdiCardAccountDetailsOutline, 13)}Your contact</button>` : nothing}
            ${!connection.isConnected && connection.problem ? html`<span class="chip chip--problem">${connection.problem}</span>` : nothing}
          </div>
        </section>
        <section class="block">${this.renderOwnRepeaterBlock()}</section>
        <div class="header-actions">
          ${this.renderAdvertButtonAndMenu(connection.isConnected)}
          <button class="icon-button" title="Settings" @click=${this.openSettings}>${renderIcon(mdiCogOutline, 20)}</button>
        </div>
      </div>
    `;
  }

  renderOwnRepeaterBlock() {
    const ownRepeater = this.findOwnRepeater();
    if (!ownRepeater) {
      return html`
        <div class="block__heading"><span class="block__kicker">${renderIcon(mdiRadioTower, 14)}Your repeater</span><span class="block__name block__name--muted">Not chosen</span></div>
        <div class="chips"><button class="chip chip--action" @click=${this.openSettings}>Choose your repeater to highlight it on the map</button></div>
      `;
    }
    this.messageRouteIndex.rebuildFromMessages(sharedMeshClient.listMessages());
    const linkToBase = this.messageRouteIndex.listRelaysHeardDirectlyByCompanion().find((relay) => ownRepeater.publicKey.startsWith(relay.hopId));
    const relaysIntoRepeater = this.messageRouteIndex.listRelaysHeardDirectlyByNode(ownRepeater.publicKey);
    const sendersInRange = this.messageRouteIndex.listSendersHeardThroughNode(ownRepeater.publicKey);
    // Without a message route through the repeater, the answer of the repeater to the range search gives the SNR.
    const answerOfRepeaterToRangeSearch = sharedMeshClient.radioRangeSearch?.resultOfLastSearch?.nodes.find((nodeInRange) => nodeInRange.publicKey === ownRepeater.publicKey);
    const snrOfRepeaterAtRadio = Number.isFinite(linkToBase?.latestSnr) ? linkToBase.latestSnr : answerOfRepeaterToRangeSearch?.snrOfNodeAtRadioDb;
    const signalQuality = findSignalQualityForSnr(snrOfRepeaterAtRadio);
    const lastSeenMs = Math.max(linkToBase?.lastSeenMs ?? 0, ownRepeater.lastAdvertMs ?? 0);
    // The radio sends a request only to a contact. So the login and the status show only while the repeater is a contact on the radio.
    const monitor = sharedMeshClient.repeaterMonitor?.repeaterPublicKey === ownRepeater.publicKey ? sharedMeshClient.repeaterMonitor : null;
    return html`
      <div class="block__heading">
        <span class="block__kicker">${renderIcon(mdiRadioTower, 14)}Your repeater</span>
        <span class="block__name">${ownRepeater.name}</span>
        ${lastSeenMs > 0 ? html`<span class="block__updated">heard ${formatElapsedTimeSince(lastSeenMs)}</span>` : nothing}
      </div>
      <div class="chips">
        ${this.renderRepeaterStatusChips(monitor)}
        ${this.renderHeardByRepeaterChip(monitor, ownRepeater)}
        ${this.renderOnwardRelayChip()}
        <span class="chip" style="--chip-accent:${signalQuality.color}">${renderIcon(mdiSineWave, 13)}${Number.isFinite(snrOfRepeaterAtRadio) ? html`<b>${formatSnr(snrOfRepeaterAtRadio)}</b> at the radio` : 'No signal reading yet'}</span>
        <span class="chip">${relaysIntoRepeater.length} ${relaysIntoRepeater.length === 1 ? 'repeater' : 'repeaters'} seen relaying to it</span>
        <span class="chip">${sendersInRange.length} ${sendersInRange.length === 1 ? 'person' : 'people'} heard through it</span>
        ${this.renderRepeaterLoginOrDetailsChip(monitor)}
      </div>
    `;
  }

  renderRepeaterStatusChips(monitor) {
    const status = monitor?.status;
    if (!monitor?.hasLogin || !status) return nothing;
    const chargePercent = estimateLithiumCellChargePercent(status.batteryMillivolts);
    const battery = BATTERY_ICON_AND_COLOR_BY_LEVEL[findBatteryLevel(status.batteryMillivolts)] ?? { iconPath: mdiBattery, color: null };
    const temperatureReading = findFirstTemperatureReading(monitor.sensorReadings);
    return html`
      ${hasBatteryReading(status) ? html`
        <button class="chip chip--button" style=${battery.color ? `--chip-accent:${battery.color}` : ''} title="Battery of the repeater" @click=${this.openRepeaterMonitor}>
          ${renderIcon(battery.iconPath, 14)}<b>${formatBatteryVoltage(status.batteryMillivolts)}</b>${chargePercent === null ? nothing : html`about ${chargePercent}%`}
        </button>` : nothing}
      <span class="chip" title="Time since the repeater started">${renderIcon(mdiTimerOutline, 13)}up ${formatUptime(status.uptimeSeconds)}</span>
      <span class="chip" title="Noise floor at the repeater">${renderIcon(mdiWaveform, 13)}${status.noiseFloorDbm} dBm noise</span>
      <span class="chip" title="Share of the uptime that the repeater transmitted">${renderIcon(mdiBroadcast, 13)}${formatAirTimeShare(status.transmitAirTimeSeconds, status.uptimeSeconds)} airtime</span>
      ${temperatureReading ? html`<span class="chip" title="Temperature at the repeater">${renderIcon(mdiThermometer, 13)}${formatSensorReading(temperatureReading).valueText}</span>` : nothing}
    `;
  }

  // The repeater reports the SNR of the last packet that it received. At a status answer, that packet is the request
  // of the radio, when the radio reaches the repeater with no relay. The share of answered requests lowers the result.
  renderHeardByRepeaterChip(monitor, ownRepeater) {
    const status = monitor?.status;
    if (!monitor?.hasLogin || !status || !ownRepeater.isInDirectRangeOfRadio) return nothing;
    const signalHealthPercentage = calculateSignalHealthPercentage(status.lastSnrDb, sharedMeshClient.companion?.spreadingFactor);
    const answeredShare = monitor.statusRequestCount > 0 ? monitor.statusAnswerCount / monitor.statusRequestCount : 1;
    const heardPercentage = Math.round(signalHealthPercentage * answeredShare);
    if (!Number.isFinite(heardPercentage)) return nothing;
    const explanation = `Signal margin of your radio at the repeater (${formatSnr(status.lastSnrDb)}), times the share of status requests with an answer (${monitor.statusAnswerCount} of ${monitor.statusRequestCount}). 100 % is 15 dB above the decode limit.`;
    return html`<span class="chip" style="--chip-accent:${findHealthColor(heardPercentage)}" title=${explanation}>${renderIcon(mdiEarHearing, 13)}hears you <b>${heardPercentage} %</b></span>`;
  }

  renderOnwardRelayChip() {
    const { checkedCount, relayedCount } = summarizeOnwardRelayOfSentMessages(sharedMeshClient.listMessages(), SENT_MESSAGE_LOOKBACK_MS);
    if (checkedCount === 0) return nothing;
    const relayedPercentage = Math.round((relayedCount / checkedCount) * 100);
    const explanation = `Channel messages of the last 7 days that a neighbour of the repeater repeated: ${relayedCount} of ${checkedCount} checked. The repeater counts the repeats that it hears.`;
    return html`<span class="chip" style="--chip-accent:${findHealthColor(relayedPercentage)}" title=${explanation}>${renderIcon(mdiTransitConnectionVariant, 13)}sent on <b>${relayedPercentage} %</b></span>`;
  }

  renderConfirmedMessagesChip() {
    const { sentCount, confirmedCount } = summarizeConfirmationOfSentMessages(sharedMeshClient.listMessages(), SENT_MESSAGE_LOOKBACK_MS);
    if (sentCount === 0) return nothing;
    const confirmedPercentage = Math.round((confirmedCount / sentCount) * 100);
    const explanation = `Messages of the last 7 days with a confirmation: ${confirmedCount} of ${sentCount}. A channel message counts when a repeater relayed it. A direct message counts when the person acknowledged it.`;
    return html`<span class="chip" style="--chip-accent:${findHealthColor(confirmedPercentage)}" title=${explanation}>${renderIcon(mdiCheckAll, 13)}confirmed <b>${confirmedPercentage} %</b></span>`;
  }

  renderRepeaterLoginOrDetailsChip(monitor) {
    if (!monitor) return nothing;
    if (!monitor.hasLogin) return html`<button class="chip chip--action" @click=${this.openRepeaterMonitor}>${renderIcon(mdiKeyVariant, 13)}${monitor.isLoggingIn ? 'Logging in…' : 'Log in to see the battery'}</button>`;
    if (monitor.isReadingStatus) return html`<button class="chip chip--action" @click=${this.openRepeaterMonitor}>Reading the status…</button>`;
    if (monitor.problem) return html`<button class="chip chip--button chip--problem" title=${monitor.statusReadAtMs ? `Status read ${formatElapsedTimeSince(monitor.statusReadAtMs)}` : ''} @click=${this.openRepeaterMonitor}>${monitor.problem}${renderIcon(mdiChevronRight, 13)}</button>`;
    return html`<button class="chip chip--action" title=${monitor.statusReadAtMs ? `Status read ${formatElapsedTimeSince(monitor.statusReadAtMs)}` : ''} @click=${this.openRepeaterMonitor}>${monitor.status ? 'Details' : 'No status yet'}${renderIcon(mdiChevronRight, 13)}</button>`;
  }

  static styles = [
    dashboardSharedStyles,
    css`
      :host { display: block; }
      .status-panel {
        position: relative;
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) minmax(0, 1.5fr) auto;
        align-items: center;
        gap: 8px 24px;
        padding: 12px 16px;
        isolation: isolate;
        overflow: visible;
      }
      /* The panel does not cut its content, so this layer cuts the moving glow at the panel border. */
      .aurora {
        position: absolute;
        inset: 0;
        z-index: -1;
        pointer-events: none;
        border-radius: inherit;
        overflow: hidden;
      }
      .aurora::before {
        content: '';
        position: absolute;
        inset: 0;
        background:
          radial-gradient(520px 200px at 6% 0%, color-mix(in srgb, var(--mesh-accent) 22%, transparent), transparent 70%),
          radial-gradient(480px 220px at 96% 110%, color-mix(in srgb, var(--mesh-accent-secondary) 20%, transparent), transparent 70%);
        animation: aurora-drift 14s ease-in-out infinite alternate;
      }
      @keyframes aurora-drift {
        from { transform: translate3d(-2%, 0, 0) scale(1); opacity: 0.85; }
        to { transform: translate3d(3%, 0, 0) scale(1.08); opacity: 1; }
      }
      section { min-width: 0; }
      .brand {
        display: flex;
        align-items: center;
        gap: 12px;
        padding-right: 20px;
        border-right: 1px solid var(--mesh-border);
        align-self: stretch;
      }
      .brand__beacon {
        position: relative;
        width: 46px;
        height: 46px;
        flex: none;
        display: grid;
        place-items: center;
        border-radius: 15px;
        color: var(--mesh-on-accent);
        background: linear-gradient(135deg, var(--mesh-accent), var(--mesh-accent-secondary));
        box-shadow: 0 14px 30px -14px var(--mesh-accent);
      }
      .brand__beacon span {
        position: absolute;
        inset: 0;
        border-radius: 15px;
        border: 1.5px solid var(--mesh-accent);
        opacity: 0;
        animation: beacon-ring 3.2s ease-out infinite;
      }
      .brand__beacon span:nth-child(2) { animation-delay: 1.05s; }
      .brand__beacon span:nth-child(3) { animation-delay: 2.1s; }
      @keyframes beacon-ring {
        0% { transform: scale(1); opacity: 0.7; }
        100% { transform: scale(1.75); opacity: 0; }
      }
      .brand__title {
        margin: 0;
        font-size: 20px;
        font-weight: 750;
        letter-spacing: -0.01em;
        line-height: 1.1;
        background: linear-gradient(120deg, var(--mesh-text) 30%, var(--mesh-accent-text));
        -webkit-background-clip: text;
        background-clip: text;
        color: transparent;
      }
      .brand__subtitle {
        font-size: 12px;
        color: var(--mesh-text-muted);
        margin-top: 3px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .block__heading {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px 10px;
        margin-bottom: 6px;
      }
      .block__kicker {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 10.5px;
        font-weight: 650;
        text-transform: uppercase;
        letter-spacing: 0.09em;
        color: var(--mesh-accent-text);
      }
      .block__name { font-size: 15px; font-weight: 650; }
      .block__name--muted { color: var(--mesh-text-muted); font-weight: 550; }
      .block__updated { font-size: 11.5px; color: var(--mesh-text-muted); }
      .state-pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 10px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 600;
        border: 1px solid var(--mesh-border);
        background: var(--mesh-surface-raised);
      }
      .state-pill[data-state='online'] { border-color: color-mix(in srgb, var(--mesh-success) 45%, transparent); }
      .state-pill[data-state='offline'] { border-color: color-mix(in srgb, var(--mesh-danger) 45%, transparent); }
      .chips { display: flex; flex-wrap: wrap; gap: 6px; }
      .chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 9px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 550;
        background: color-mix(in srgb, var(--mesh-surface-raised) 80%, transparent);
        border: 1px solid var(--mesh-border);
        white-space: nowrap;
        color: var(--mesh-text);
      }
      .chip .icon { color: var(--chip-accent, var(--mesh-accent-text)); }
      .chip b { color: var(--chip-accent, inherit); font-variant-numeric: tabular-nums; }
      .chip--problem { border-color: color-mix(in srgb, var(--mesh-danger) 50%, transparent); white-space: normal; }
      .chip--action { cursor: pointer; border-style: dashed; font: inherit; font-size: 11.5px; font-weight: 600; }
      .chip--button { cursor: pointer; font: inherit; font-size: 11.5px; font-weight: 550; }
      .chip--button:hover { border-color: color-mix(in srgb, var(--mesh-accent) 65%, transparent); }
      .chip--action:hover { border-color: color-mix(in srgb, var(--mesh-accent) 65%, transparent); color: var(--mesh-accent-text); }
      .header-actions { align-self: start; display: flex; align-items: center; gap: 8px; }
      .advert { position: relative; }
      .advert__button { display: inline-flex; align-items: center; gap: 7px; height: 36px; padding: 0 13px; border-radius: 12px; border: 1px solid color-mix(in srgb, var(--mesh-accent) 45%, transparent); background: color-mix(in srgb, var(--mesh-accent) 12%, var(--mesh-surface)); font-size: 13px; font-weight: 650; cursor: pointer; white-space: nowrap; transition: transform 0.18s var(--mesh-ease-out), border-color 0.18s, background 0.18s; }
      .advert__button .icon { color: var(--mesh-accent-text); }
      .advert__button:hover:not(:disabled) { transform: translateY(-1px); border-color: color-mix(in srgb, var(--mesh-accent) 75%, transparent); }
      .advert__button:disabled { opacity: 0.45; cursor: default; }
      .advert__button[aria-expanded='true'] { background: color-mix(in srgb, var(--mesh-accent) 22%, var(--mesh-surface)); }
      .advert__menu, .advert__result { position: absolute; top: calc(100% + 8px); right: 0; z-index: 1200; background: var(--mesh-surface); border: 1px solid var(--mesh-border); border-radius: var(--mesh-radius-medium); box-shadow: var(--mesh-shadow); animation: advert-menu-in 0.18s var(--mesh-ease-out); }
      @keyframes advert-menu-in { from { opacity: 0; transform: translateY(-6px); } }
      .advert__menu { width: 300px; padding: 6px; display: grid; gap: 2px; }
      .advert__menu button { display: grid; gap: 2px; text-align: left; padding: 9px 10px; border: none; border-radius: 10px; background: transparent; cursor: pointer; }
      .advert__menu button:hover { background: color-mix(in srgb, var(--mesh-accent) 12%, transparent); }
      .advert__menu b { font-size: 13.5px; font-weight: 650; }
      .advert__menu small { font-size: 11.5px; line-height: 1.4; color: var(--mesh-text-muted); }
      .advert__menu p { margin: 4px 0 0; padding: 8px 10px 4px; border-top: 1px solid var(--mesh-border); font-size: 11.5px; line-height: 1.45; color: var(--mesh-text-muted); }
      .advert__result { padding: 8px 12px; font-size: 12.5px; font-weight: 600; white-space: nowrap; }
      @media (max-width: 1080px) {
        .status-panel { grid-template-columns: minmax(0, 1fr) auto; }
        .brand { border-right: none; padding-right: 0; }
        .block { grid-column: 1 / -1; }
        .header-actions { grid-row: 1; grid-column: 2; }
      }
    `,
  ];
}
