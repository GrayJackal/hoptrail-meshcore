import { LitElement, css, html, nothing } from 'lit';
import { mdiClose, mdiRefresh, renderIcon } from './dashboard-icons.js';
import { dashboardSharedStyles, followSystemDarkMode } from './dashboard-shared-styles.js';
import { OPEN_RADIO_CHOOSER_EVENT, OPEN_RADIO_SETUP_EVENT } from './dashboard-events.js';
import { sharedMeshClient } from './MeshClient.js';
import { NODE_TYPE_REPEATER } from './node-types.js';

const CONNECTION_KIND_SERIAL = 'serial';
const CONNECTION_KIND_TCP = 'tcp';
const DEFAULT_TCP_PORT = 5000;
const REGIONAL_PROFILE_MESHCORE_DEFAULT = 'meshcore-default';
const REGIONAL_PROFILE_PORTUGAL = 'portugal';

export class SettingsDialog extends LitElement {
  static properties = {
    connectionKind: { state: true },
    serialPortPath: { state: true },
    tcpHost: { state: true },
    tcpPort: { state: true },
    ownRepeaterPublicKeyPrefix: { state: true },
    latitudeText: { state: true },
    longitudeText: { state: true },
    notifyOnDirectMessage: { state: true },
    notifyOnMention: { state: true },
    playNotificationSound: { state: true },
    regionalProfile: { state: true },
    downloadPublicNodeMap: { state: true },
    checkOnwardRelayOfSentMessages: { state: true },
    alwaysOpenChosenRadio: { state: true },
    startWithSystem: { state: true },
    keepRunningInBackground: { state: true },
    serialPorts: { state: true },
    errorText: { state: true },
    isSaving: { state: true },
  };

  constructor() {
    super();
    const settings = sharedMeshClient.settings;
    const connection = settings.connection ?? {};
    this.connectionKind = connection.kind ?? CONNECTION_KIND_SERIAL;
    this.serialPortPath = connection.serialPortPath ?? '';
    this.tcpHost = connection.host ?? '';
    this.tcpPort = String(connection.port ?? DEFAULT_TCP_PORT);
    this.ownRepeaterPublicKeyPrefix = settings.ownRepeaterPublicKeyPrefix ?? '';
    this.latitudeText = settings.companionMapPosition ? String(settings.companionMapPosition.latitude) : '';
    this.longitudeText = settings.companionMapPosition ? String(settings.companionMapPosition.longitude) : '';
    this.notifyOnDirectMessage = settings.notifyOnDirectMessage !== false;
    this.notifyOnMention = settings.notifyOnMention !== false;
    this.playNotificationSound = settings.playNotificationSound !== false;
    this.regionalProfile = settings.regionalProfile ?? REGIONAL_PROFILE_MESHCORE_DEFAULT;
    this.downloadPublicNodeMap = settings.downloadPublicNodeMap !== false;
    this.checkOnwardRelayOfSentMessages = settings.checkOnwardRelayOfSentMessages !== false;
    this.alwaysOpenChosenRadio = settings.alwaysOpenChosenRadio !== false;
    this.startWithSystem = settings.startWithSystem !== false;
    this.keepRunningInBackground = settings.keepRunningInBackground !== false;
    this.serialPorts = [];
    this.errorText = '';
    this.isSaving = false;
  }

  connectedCallback() {
    super.connectedCallback();
    this.stopFollowingDarkMode = followSystemDarkMode(this);
    this.reloadSerialPorts();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.stopFollowingDarkMode?.();
  }

  async reloadSerialPorts() {
    try {
      this.serialPorts = (await sharedMeshClient.runCommand('listSerialPorts')).serialPorts;
      if (!this.serialPortPath && this.serialPorts.length === 1) this.serialPortPath = this.serialPorts[0].path;
    } catch (error) {
      this.errorText = `The list of USB ports is not available: ${error?.message ?? error}`;
    }
  }

  closeDialog() {
    this.dispatchEvent(new CustomEvent('close-settings'));
  }

  buildSettingsFromForm() {
    const hasPosition = this.latitudeText.trim() !== '' || this.longitudeText.trim() !== '';
    const latitude = Number(this.latitudeText.replace(',', '.'));
    const longitude = Number(this.longitudeText.replace(',', '.'));
    if (hasPosition && !(Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180)) throw new Error('Give the position as two numbers, for example 12.3456 and -1.2345.');
    let connection = null;
    if (this.connectionKind === CONNECTION_KIND_SERIAL && this.serialPortPath) connection = { kind: CONNECTION_KIND_SERIAL, serialPortPath: this.serialPortPath };
    if (this.connectionKind === CONNECTION_KIND_TCP) {
      const port = Number(this.tcpPort);
      if (!this.tcpHost.trim() || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Give the address of the radio and a port from 1 to 65535.');
      connection = { kind: CONNECTION_KIND_TCP, host: this.tcpHost.trim(), port };
    }
    return {
      connection,
      ownRepeaterPublicKeyPrefix: this.ownRepeaterPublicKeyPrefix,
      companionMapPosition: hasPosition ? { latitude, longitude } : null,
      notifyOnDirectMessage: this.notifyOnDirectMessage,
      notifyOnMention: this.notifyOnMention,
      playNotificationSound: this.playNotificationSound,
      regionalProfile: this.regionalProfile,
      downloadPublicNodeMap: this.downloadPublicNodeMap,
      checkOnwardRelayOfSentMessages: this.checkOnwardRelayOfSentMessages,
      alwaysOpenChosenRadio: this.alwaysOpenChosenRadio,
      startWithSystem: this.startWithSystem,
      keepRunningInBackground: this.keepRunningInBackground,
    };
  }

  async saveSettings(event) {
    event.preventDefault();
    this.errorText = '';
    let settings;
    try {
      settings = this.buildSettingsFromForm();
    } catch (error) {
      this.errorText = error.message;
      return;
    }
    this.isSaving = true;
    try {
      await sharedMeshClient.runCommand('saveSettingChanges', settings);
      this.closeDialog();
    } catch (error) {
      this.errorText = `The settings were not saved: ${error?.message ?? error}`;
      this.isSaving = false;
    }
  }

  render() {
    const repeaters = sharedMeshClient.contactNodes.filter((contact) => contact.type === NODE_TYPE_REPEATER).sort((first, second) => first.name.localeCompare(second.name));
    const companion = sharedMeshClient.companion;
    const radioPositionText = Number.isFinite(companion?.advertisedLatitude) ? `The radio reports ${companion.advertisedLatitude.toFixed(4)}, ${companion.advertisedLongitude.toFixed(4)}.` : 'The radio reports no position.';
    return html`
      <div class="backdrop" @click=${(event) => { if (event.target === event.currentTarget) this.closeDialog(); }}>
        <form class="dialog" @submit=${this.saveSettings}>
          <header class="dialog__header"><span>Settings</span><button type="button" class="icon-button" title="Close" @click=${this.closeDialog}>${renderIcon(mdiClose, 18)}</button></header>

          <fieldset>
            <legend>Radio connection</legend>
            <div class="segmented">
              <button type="button" aria-pressed=${this.connectionKind === CONNECTION_KIND_SERIAL ? 'true' : 'false'} @click=${() => { this.connectionKind = CONNECTION_KIND_SERIAL; }}>USB</button>
              <button type="button" aria-pressed=${this.connectionKind === CONNECTION_KIND_TCP ? 'true' : 'false'} @click=${() => { this.connectionKind = CONNECTION_KIND_TCP; }}>Network</button>
            </div>
            ${this.connectionKind === CONNECTION_KIND_SERIAL ? html`
              <label class="field"><span class="field__label">USB port</span>
                <span class="field__row">
                  <select .value=${this.serialPortPath} @change=${(event) => { this.serialPortPath = event.target.value; }}>
                    <option value="" ?selected=${!this.serialPortPath}>No radio</option>
                    ${this.serialPorts.map((port) => html`<option value=${port.path} ?selected=${port.path === this.serialPortPath}>${port.path}${port.description ? ` – ${port.description}` : ''}</option>`)}
                    ${this.serialPortPath && !this.serialPorts.some((port) => port.path === this.serialPortPath) ? html`<option value=${this.serialPortPath} selected>${this.serialPortPath} (not present now)</option>` : nothing}
                  </select>
                  <button type="button" class="icon-button" title="Look for ports again" @click=${this.reloadSerialPorts}>${renderIcon(mdiRefresh, 18)}</button>
                </span>
              </label>
              <p class="note">One program at a time can use the radio.</p>` : html`
              <div class="field__row">
                <label class="field field--grow"><span class="field__label">Address</span><input type="text" placeholder="192.168.1.50" .value=${this.tcpHost} @input=${(event) => { this.tcpHost = event.target.value; }} /></label>
                <label class="field field--port"><span class="field__label">Port</span><input type="text" inputmode="numeric" .value=${this.tcpPort} @input=${(event) => { this.tcpPort = event.target.value; }} /></label>
              </div>
              <p class="note">Needs the Wi-Fi companion firmware.</p>`}
            <div class="button-row">
              <button type="button" class="outline-button" @click=${() => window.dispatchEvent(new CustomEvent(OPEN_RADIO_CHOOSER_EVENT))}>Choose a different radio…</button>
              <button type="button" class="outline-button" @click=${() => window.dispatchEvent(new CustomEvent(OPEN_RADIO_SETUP_EVENT))}>Set up or update this radio…</button>
            </div>
          </fieldset>

          <fieldset>
            <legend>Your repeater</legend>
            <label class="field"><span class="field__label">Repeater to highlight</span>
              <select @change=${(event) => { this.ownRepeaterPublicKeyPrefix = event.target.value; }}>
                <option value="" ?selected=${!this.ownRepeaterPublicKeyPrefix}>None</option>
                ${repeaters.map((repeater) => html`<option value=${repeater.publicKeyPrefix} ?selected=${this.ownRepeaterPublicKeyPrefix && repeater.publicKey.startsWith(this.ownRepeaterPublicKeyPrefix)}>${repeater.name}</option>`)}
              </select>
            </label>
            <label class="check"><input type="checkbox" .checked=${this.checkOnwardRelayOfSentMessages} @change=${(event) => { this.checkOnwardRelayOfSentMessages = event.target.checked; }} /><span>Check that a neighbour repeats each channel message that you send</span></label>
            <p class="note">Sends two status requests to the repeater for each message.</p>
          </fieldset>

          <fieldset>
            <legend>Radio position on the map</legend>
            <div class="field__row">
              <label class="field field--grow"><span class="field__label">Latitude</span><input type="text" inputmode="decimal" placeholder="12.3456" .value=${this.latitudeText} @input=${(event) => { this.latitudeText = event.target.value; }} /></label>
              <label class="field field--grow"><span class="field__label">Longitude</span><input type="text" inputmode="decimal" placeholder="-1.2345" .value=${this.longitudeText} @input=${(event) => { this.longitudeText = event.target.value; }} /></label>
            </div>
            <p class="note">${radioPositionText} Used on this map only. Never sent.</p>
          </fieldset>

          <fieldset>
            <legend>Network</legend>
            <label class="field"><span class="field__label">Conventions</span>
              <select @change=${(event) => { this.regionalProfile = event.target.value; }}>
                <option value=${REGIONAL_PROFILE_MESHCORE_DEFAULT} ?selected=${this.regionalProfile !== REGIONAL_PROFILE_PORTUGAL}>MeshCore defaults</option>
                <option value=${REGIONAL_PROFILE_PORTUGAL} ?selected=${this.regionalProfile === REGIONAL_PROFILE_PORTUGAL}>Portugal (meshcore.pt)</option>
              </select>
            </label>
            <p class="note">Sets the suggestions in the radio setup.</p>
            <label class="check"><input type="checkbox" .checked=${this.downloadPublicNodeMap} @change=${(event) => { this.downloadPublicNodeMap = event.target.checked; }} /><span>Download the positions of public repeaters</span></label>
            <p class="note">From map.meshcore.dev, one time each week. Sends no data of yours.</p>
          </fieldset>

          <fieldset>
            <legend>Notifications</legend>
            <label class="check"><input type="checkbox" .checked=${this.notifyOnDirectMessage} @change=${(event) => { this.notifyOnDirectMessage = event.target.checked; }} /><span>When a direct message arrives</span></label>
            <label class="check"><input type="checkbox" .checked=${this.notifyOnMention} @change=${(event) => { this.notifyOnMention = event.target.checked; }} /><span>When a person mentions you in a channel</span></label>
            ${sharedMeshClient.hasDesktopShell ? html`<label class="check"><input type="checkbox" .checked=${this.playNotificationSound} @change=${(event) => { this.playNotificationSound = event.target.checked; }} /><span>Play a sound</span></label>` : nothing}
          </fieldset>

          <fieldset>
            <legend>App</legend>
            <label class="check"><input type="checkbox" .checked=${this.alwaysOpenChosenRadio} @change=${(event) => { this.alwaysOpenChosenRadio = event.target.checked; }} /><span>Always open this radio</span></label>
            ${sharedMeshClient.hasDesktopShell ? html`
              <label class="check"><input type="checkbox" .checked=${this.startWithSystem} @change=${(event) => { this.startWithSystem = event.target.checked; }} /><span>${navigator.userAgent.includes('Windows') ? 'Start with Windows' : 'Start with the computer'}</span></label>
              <label class="check"><input type="checkbox" .checked=${this.keepRunningInBackground} @change=${(event) => { this.keepRunningInBackground = event.target.checked; }} /><span>Close to the background</span></label>` : nothing}
          </fieldset>

          ${this.errorText ? html`<p class="error">${this.errorText}</p>` : nothing}
          <div class="actions">
            <button type="button" class="text-button" @click=${this.closeDialog}>Cancel</button>
            <button type="submit" class="primary-button" ?disabled=${this.isSaving}>${this.isSaving ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </div>
    `;
  }

  static styles = [
    dashboardSharedStyles,
    css`
      :host { position: fixed; inset: 0; z-index: 2000; display: block; }
      .backdrop {
        position: absolute;
        inset: 0;
        display: grid;
        place-items: center;
        padding: 20px;
        background: color-mix(in srgb, #020617 60%, transparent);
        backdrop-filter: blur(5px);
        animation: backdrop-in 0.2s ease-out;
      }
      @keyframes backdrop-in { from { opacity: 0; } }
      .dialog {
        width: min(520px, 100%);
        max-height: 100%;
        overflow-y: auto;
        background: var(--mesh-surface);
        border: 1px solid var(--mesh-border);
        border-radius: var(--mesh-radius-large);
        box-shadow: var(--mesh-shadow);
        padding: 16px 18px 18px;
        display: grid;
        gap: 14px;
        animation: dialog-in 0.3s var(--mesh-ease-out);
      }
      @keyframes dialog-in { from { opacity: 0; transform: translateY(16px) scale(0.98); } }
      .dialog__header { display: flex; align-items: center; justify-content: space-between; font-size: 17px; font-weight: 650; }
      fieldset { border: 1px solid var(--mesh-border); border-radius: var(--mesh-radius-medium); margin: 0; padding: 10px 12px 12px; display: grid; gap: 8px; min-width: 0; }
      legend { padding: 0 6px; font-size: 10.5px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.09em; color: var(--mesh-accent-text); }
      .field { display: grid; gap: 5px; min-width: 0; }
      .field--grow { flex: 1; }
      .field--port { width: 96px; }
      .field__label { font-size: 12px; font-weight: 600; color: var(--mesh-text-muted); }
      .field__row { display: flex; align-items: flex-end; gap: 8px; }
      select, input[type='text'] {
        width: 100%;
        min-width: 0;
        padding: 9px 10px;
        border-radius: 10px;
        border: 1px solid var(--mesh-border);
        background: var(--mesh-surface-sunken);
        color: var(--mesh-text);
        font: inherit;
        font-size: 13.5px;
      }
      select:focus-visible, input:focus-visible { outline: none; border-color: color-mix(in srgb, var(--mesh-accent) 70%, transparent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--mesh-accent) 18%, transparent); }
      .segmented { display: inline-flex; border: 1px solid var(--mesh-border); border-radius: 10px; overflow: hidden; justify-self: start; }
      .segmented button { border: none; background: transparent; padding: 7px 16px; font-size: 13px; font-weight: 600; color: var(--mesh-text-muted); cursor: pointer; }
      .segmented button[aria-pressed='true'] { background: color-mix(in srgb, var(--mesh-accent) 20%, transparent); color: var(--mesh-text); }
      .note { margin: 0; font-size: 11.5px; line-height: 1.45; color: var(--mesh-text-muted); }
      .check { display: flex; align-items: center; gap: 9px; font-size: 13.5px; cursor: pointer; }
      .check input { width: 16px; height: 16px; accent-color: var(--mesh-accent-strong); }
      .error { margin: 0; padding: 9px 12px; border-radius: 12px; font-size: 12.5px; background: color-mix(in srgb, var(--mesh-danger) 14%, transparent); border: 1px solid color-mix(in srgb, var(--mesh-danger) 45%, transparent); }
      .actions { display: flex; justify-content: flex-end; gap: 10px; }
      .primary-button { border: none; border-radius: 12px; padding: 10px 22px; font-weight: 650; background: linear-gradient(135deg, var(--mesh-accent), var(--mesh-accent-secondary)); color: var(--mesh-on-accent); cursor: pointer; }
      .primary-button:disabled { opacity: 0.5; cursor: default; }
      .text-button { border: none; background: transparent; color: var(--mesh-text-muted); font-weight: 600; padding: 10px 12px; cursor: pointer; border-radius: 10px; }
      .text-button:hover { color: var(--mesh-text); }
      .button-row { display: flex; flex-wrap: wrap; gap: 8px; }
      .outline-button { justify-self: start; border: 1px solid var(--mesh-border); border-radius: 10px; padding: 8px 14px; font-size: 13px; font-weight: 600; background: transparent; color: var(--mesh-text); cursor: pointer; }
      .outline-button:hover { border-color: color-mix(in srgb, var(--mesh-accent) 60%, transparent); }
    `,
  ];
}
