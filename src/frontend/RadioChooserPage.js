import { LitElement, css, html, nothing } from 'lit';
import { mdiAlertOutline, mdiAntenna, mdiChevronRight, mdiClose, mdiCreationOutline, mdiLanConnect, mdiUsbPort, renderIcon } from './dashboard-icons.js';
import { OPEN_RADIO_SETUP_EVENT } from './dashboard-events.js';
import { dashboardSharedStyles, followSystemDarkMode } from './dashboard-shared-styles.js';
import { sharedMeshClient } from './MeshClient.js';

const CONNECTION_KIND_SERIAL = 'serial';
const CONNECTION_KIND_TCP = 'tcp';
const DEFAULT_TCP_PORT = 5000;
const SERIAL_PORT_POLL_INTERVAL_MS = 2000;
const RADIO_ANSWER_WAIT_MS = 8000;
// The USB vendors of the serial chips on LoRa boards: Espressif, Silicon Labs, QinHeng, FTDI, Adafruit, Seeed, Nordic.
const USB_VENDOR_IDS_OF_RADIO_BOARDS = new Set(['303a', '10c4', '1a86', '0403', '239a', '2886', '1915']);

// The first page of the app. The user selects the USB port of the radio, then connects to a radio that runs
// MeshCore already, or starts the setup of a new radio.
export class RadioChooserPage extends LitElement {
  static properties = {
    serialPorts: { state: true },
    selectedSerialPortPath: { state: true },
    newSerialPortPaths: { state: true },
    isWaitingForRadioAnswer: { state: true },
    problemText: { state: true },
    tcpHost: { state: true },
    tcpPort: { state: true },
    sessionRevision: { state: true },
  };

  constructor() {
    super();
    const connectionSettings = sharedMeshClient.settings.connection ?? {};
    this.serialPorts = null;
    this.selectedSerialPortPath = connectionSettings.serialPortPath ?? '';
    this.newSerialPortPaths = new Set();
    this.isWaitingForRadioAnswer = false;
    this.problemText = '';
    this.tcpHost = connectionSettings.host ?? '';
    this.tcpPort = String(connectionSettings.port ?? DEFAULT_TCP_PORT);
    this.sessionRevision = 0;
    this.serialPortPollTimer = null;
    this.radioAnswerWaitTimer = null;
    this.applySessionChangeToView = () => {
      this.sessionRevision = sharedMeshClient.revision;
      if (this.isWaitingForRadioAnswer && sharedMeshClient.connection.isConnected) this.closePage();
    };
  }

  connectedCallback() {
    super.connectedCallback();
    this.stopFollowingDarkMode = followSystemDarkMode(this);
    sharedMeshClient.addEventListener('changed', this.applySessionChangeToView);
    this.reloadSerialPorts();
    this.serialPortPollTimer = window.setInterval(() => this.reloadSerialPorts(), SERIAL_PORT_POLL_INTERVAL_MS);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.stopFollowingDarkMode?.();
    sharedMeshClient.removeEventListener('changed', this.applySessionChangeToView);
    window.clearInterval(this.serialPortPollTimer);
    window.clearTimeout(this.radioAnswerWaitTimer);
  }

  closePage() {
    window.clearTimeout(this.radioAnswerWaitTimer);
    this.isWaitingForRadioAnswer = false;
    this.dispatchEvent(new CustomEvent('close-radio-chooser'));
  }

  // A port that appears while the page is open is the radio that the user connected a moment ago.
  async reloadSerialPorts() {
    let serialPorts;
    try {
      serialPorts = (await sharedMeshClient.runCommand('listSerialPorts')).serialPorts;
    } catch {
      return;
    }
    const isFirstList = this.serialPorts === null;
    const knownPaths = new Set((this.serialPorts ?? []).map((port) => port.path));
    const appearedPaths = isFirstList ? [] : serialPorts.filter((port) => !knownPaths.has(port.path)).map((port) => port.path);
    this.serialPorts = serialPorts;
    if (appearedPaths.length > 0) {
      this.newSerialPortPaths = new Set([...this.newSerialPortPaths, ...appearedPaths]);
      this.selectedSerialPortPath = appearedPaths[0];
    }
    if (!serialPorts.some((port) => port.path === this.selectedSerialPortPath)) this.selectedSerialPortPath = (serialPorts.find((port) => this.isPortOfRadioBoard(port)) ?? (serialPorts.length === 1 ? serialPorts[0] : null))?.path ?? '';
  }

  isPortOfConnectedRadio(port) {
    const connection = sharedMeshClient.connection;
    return connection.isConnected && connection.settings?.kind === CONNECTION_KIND_SERIAL && connection.settings.serialPortPath === port.path;
  }

  async saveCheckboxSetting(settingName, isChecked) {
    try {
      await sharedMeshClient.runCommand('saveSettingChanges', { [settingName]: isChecked });
    } catch (error) {
      this.problemText = `The setting was not saved: ${error?.message ?? error}`;
    }
  }

  isPortOfRadioBoard(port) {
    return USB_VENDOR_IDS_OF_RADIO_BOARDS.has(String(port.usbVendorId ?? '').toLowerCase());
  }

  async saveConnectionSettings(connection) {
    this.problemText = '';
    try {
      await sharedMeshClient.runCommand('saveSettingChanges', { connection });
      return true;
    } catch (error) {
      this.problemText = `The radio was not selected: ${error?.message ?? error}`;
      return false;
    }
  }

  async connectToRadioAndWaitForAnswer(connection, radioDescription) {
    if (!(await this.saveConnectionSettings(connection))) return;
    if (sharedMeshClient.connection.isConnected) {
      this.closePage();
      return;
    }
    this.isWaitingForRadioAnswer = true;
    window.clearTimeout(this.radioAnswerWaitTimer);
    this.radioAnswerWaitTimer = window.setTimeout(() => {
      this.isWaitingForRadioAnswer = false;
      this.problemText = `No answer from ${radioDescription}. Close other programs that use it, or set it up as a new radio.`;
    }, RADIO_ANSWER_WAIT_MS);
  }

  connectToSelectedUsbRadio() {
    if (!this.selectedSerialPortPath) return;
    this.connectToRadioAndWaitForAnswer({ kind: CONNECTION_KIND_SERIAL, serialPortPath: this.selectedSerialPortPath }, this.selectedSerialPortPath);
  }

  connectToNetworkRadio(event) {
    event.preventDefault();
    const port = Number(this.tcpPort);
    if (!this.tcpHost.trim() || !Number.isInteger(port) || port < 1 || port > 65535) {
      this.problemText = 'Give the address of the radio and a port from 1 to 65535.';
      return;
    }
    this.connectToRadioAndWaitForAnswer({ kind: CONNECTION_KIND_TCP, host: this.tcpHost.trim(), port }, `${this.tcpHost.trim()}:${port}`);
  }

  async startSetupOfNewRadio() {
    if (!this.selectedSerialPortPath) return;
    window.clearTimeout(this.radioAnswerWaitTimer);
    this.isWaitingForRadioAnswer = false;
    if (await this.saveConnectionSettings({ kind: CONNECTION_KIND_SERIAL, serialPortPath: this.selectedSerialPortPath })) window.dispatchEvent(new CustomEvent(OPEN_RADIO_SETUP_EVENT));
  }

  render() {
    const serialPorts = this.serialPorts ?? [];
    const hasSelectedPort = Boolean(this.selectedSerialPortPath);
    const canReturnToDashboard = Boolean(sharedMeshClient.settings.connection);
    const selectedRadioIsConnected = serialPorts.some((port) => port.path === this.selectedSerialPortPath && this.isPortOfConnectedRadio(port));
    const connectedRadioName = sharedMeshClient.companion?.name || 'this radio';
    const savedConnectionIsOnNetwork = sharedMeshClient.settings.connection?.kind === CONNECTION_KIND_TCP;
    return html`
      <div class="page">
        <div class="card">
          <header class="heading">
            <div class="heading__beacon">${renderIcon(mdiAntenna, 26)}</div>
            <div class="heading__text">
              <h1>Choose your radio</h1>
              <p>Plug the radio in with USB.</p>
            </div>
            ${canReturnToDashboard ? html`<button class="icon-button" title="Back to the dashboard" @click=${this.closePage}>${renderIcon(mdiClose, 18)}</button>` : nothing}
          </header>

          <div class="ports" role="radiogroup" aria-label="USB ports">
            ${serialPorts.map((port) => html`
              <button type="button" class="port" role="radio" aria-checked=${port.path === this.selectedSerialPortPath ? 'true' : 'false'} @click=${() => { this.selectedSerialPortPath = port.path; this.problemText = ''; }}>
                <span class="port__icon">${renderIcon(mdiUsbPort, 20)}</span>
                <span class="port__text"><b>${port.path}</b><small>${port.description || 'USB serial device'}</small></span>
                ${this.isPortOfConnectedRadio(port) ? html`<span class="badge badge--connected"><span class="status-dot" data-state="online"></span>${connectedRadioName}</span>` : this.newSerialPortPaths.has(port.path) ? html`<span class="badge badge--new">Connected now</span>` : this.isPortOfRadioBoard(port) ? html`<span class="badge">Looks like a radio board</span>` : nothing}
              </button>`)}
            ${this.serialPorts !== null && serialPorts.length === 0 ? html`<div class="ports__empty"><span class="ports__pulse"></span>No radio found. Plug it in with a USB data cable.</div>` : nothing}
          </div>

          <div class="choices">
            <button type="button" class="choice choice--new-radio" ?disabled=${!hasSelectedPort} @click=${this.startSetupOfNewRadio}>
              <span class="choice__icon">${renderIcon(mdiCreationOutline, 26)}</span>
              <span class="choice__text"><b>Set up a new radio</b><small>Install the firmware and name the radio.</small></span>
              ${renderIcon(mdiChevronRight, 22)}
            </button>
            <button type="button" class="choice" ?data-connected=${selectedRadioIsConnected} ?disabled=${!hasSelectedPort || this.isWaitingForRadioAnswer} @click=${this.connectToSelectedUsbRadio}>
              <span class="choice__icon">${renderIcon(mdiLanConnect, 24)}</span>
              <span class="choice__text"><b>${this.isWaitingForRadioAnswer ? 'Connecting…' : selectedRadioIsConnected ? `Continue with ${connectedRadioName}` : 'Connect'}</b><small>${selectedRadioIsConnected ? 'Open the chat and the map.' : 'The radio already runs MeshCore.'}</small></span>
              ${renderIcon(mdiChevronRight, 22)}
            </button>
          </div>

          ${this.problemText ? html`<p class="problem">${renderIcon(mdiAlertOutline, 16)}<span>${this.problemText}</span></p>` : nothing}

          <details class="network" ?open=${savedConnectionIsOnNetwork}>
            <summary>Radio on Wi-Fi</summary>
            <form class="network__form" @submit=${this.connectToNetworkRadio}>
              <label class="field field--grow"><span class="field__label">Address</span><input type="text" placeholder="192.168.1.50" .value=${this.tcpHost} @input=${(event) => { this.tcpHost = event.target.value; }} /></label>
              <label class="field field--port"><span class="field__label">Port</span><input type="text" inputmode="numeric" .value=${this.tcpPort} @input=${(event) => { this.tcpPort = event.target.value; }} /></label>
              <button type="submit" class="outline-button" ?disabled=${this.isWaitingForRadioAnswer}>Connect</button>
            </form>
          </details>

          <div class="checks">
            <label class="check"><input type="checkbox" .checked=${sharedMeshClient.settings.alwaysOpenChosenRadio !== false} @change=${(event) => this.saveCheckboxSetting('alwaysOpenChosenRadio', event.target.checked)} /><span>Always open this radio</span></label>
            ${sharedMeshClient.hasDesktopShell ? html`
              <label class="check"><input type="checkbox" .checked=${sharedMeshClient.settings.startWithSystem !== false} @change=${(event) => this.saveCheckboxSetting('startWithSystem', event.target.checked)} /><span>${navigator.userAgent.includes('Windows') ? 'Start with Windows' : 'Start with the computer'}</span></label>
              <label class="check"><input type="checkbox" .checked=${sharedMeshClient.settings.keepRunningInBackground !== false} @change=${(event) => this.saveCheckboxSetting('keepRunningInBackground', event.target.checked)} /><span>Close to the background</span></label>` : nothing}
          </div>
        </div>
      </div>
    `;
  }

  static styles = [
    dashboardSharedStyles,
    css`
      :host { display: block; }
      .page {
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: 20px;
        background:
          radial-gradient(700px 320px at 15% 0%, color-mix(in srgb, var(--mesh-accent) 14%, transparent), transparent 70%),
          radial-gradient(640px 340px at 90% 100%, color-mix(in srgb, var(--mesh-accent-secondary) 14%, transparent), transparent 70%);
      }
      .card {
        width: min(620px, 100%);
        display: grid;
        gap: 16px;
        padding: 22px;
        background: var(--mesh-surface);
        border: 1px solid var(--mesh-border);
        border-radius: var(--mesh-radius-large);
        box-shadow: var(--mesh-shadow);
        animation: card-in 0.4s var(--mesh-ease-out);
      }
      @keyframes card-in { from { opacity: 0; transform: translateY(14px); } }
      .heading { display: flex; align-items: center; gap: 14px; }
      .heading__beacon { width: 50px; height: 50px; flex: none; display: grid; place-items: center; border-radius: 16px; color: var(--mesh-on-accent); background: linear-gradient(135deg, var(--mesh-accent), var(--mesh-accent-secondary)); box-shadow: 0 14px 30px -14px var(--mesh-accent); }
      .heading__text { flex: 1; min-width: 0; }
      h1 { margin: 0; font-size: 22px; font-weight: 750; letter-spacing: -0.01em; }
      .heading p { margin: 3px 0 0; font-size: 13px; color: var(--mesh-text-muted); }
      .ports { display: grid; gap: 8px; }
      .port { display: flex; align-items: center; gap: 12px; padding: 10px 12px; text-align: left; border-radius: var(--mesh-radius-medium); border: 1px solid var(--mesh-border); background: var(--mesh-surface-raised); cursor: pointer; transition: border-color 0.18s, background 0.18s; }
      .port:hover { border-color: color-mix(in srgb, var(--mesh-accent) 45%, transparent); }
      .port[aria-checked='true'] { border-color: color-mix(in srgb, var(--mesh-accent) 70%, transparent); background: color-mix(in srgb, var(--mesh-accent) 10%, var(--mesh-surface)); }
      .port__icon { width: 36px; height: 36px; flex: none; display: grid; place-items: center; border-radius: 11px; background: var(--mesh-surface-sunken); color: var(--mesh-accent-text); }
      .port__text { flex: 1; min-width: 0; display: grid; }
      .port__text b { font-size: 14.5px; font-weight: 650; }
      .port__text small { font-size: 12px; color: var(--mesh-text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .badge { flex: none; padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 600; border: 1px solid var(--mesh-border); color: var(--mesh-text-muted); }
      .badge--connected { display: inline-flex; align-items: center; gap: 6px; border-color: color-mix(in srgb, var(--mesh-success) 55%, transparent); color: var(--mesh-text); }
      .choice[data-connected] { border-color: color-mix(in srgb, var(--mesh-success) 55%, transparent); }
      .choice[data-connected] .choice__icon { color: var(--mesh-success); }
      .checks { display: flex; flex-wrap: wrap; gap: 8px 18px; padding-top: 12px; border-top: 1px solid var(--mesh-border); }
      .check { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--mesh-text-muted); cursor: pointer; }
      .check input { width: 15px; height: 15px; accent-color: var(--mesh-accent-strong); }
      .badge--new { border-color: color-mix(in srgb, var(--mesh-success) 55%, transparent); color: var(--mesh-text); background: color-mix(in srgb, var(--mesh-success) 14%, transparent); }
      .ports__empty { display: flex; align-items: center; gap: 10px; padding: 16px 12px; border-radius: var(--mesh-radius-medium); border: 1px dashed var(--mesh-border); font-size: 13px; color: var(--mesh-text-muted); }
      .ports__pulse { width: 9px; height: 9px; flex: none; border-radius: 50%; background: var(--mesh-warning); animation: waiting-pulse 1.6s ease-in-out infinite; }
      @keyframes waiting-pulse { 0%, 100% { opacity: 0.3; } 50% { opacity: 1; } }
      .choices { display: grid; gap: 10px; }
      .choice { display: flex; align-items: center; gap: 14px; padding: 14px; text-align: left; border-radius: var(--mesh-radius-medium); border: 1px solid var(--mesh-border); background: var(--mesh-surface-raised); cursor: pointer; transition: transform 0.18s var(--mesh-ease-out), border-color 0.18s, box-shadow 0.18s; }
      .choice:hover:not(:disabled) { transform: translateY(-1px); border-color: color-mix(in srgb, var(--mesh-accent) 60%, transparent); }
      .choice:disabled { opacity: 0.45; cursor: default; }
      .choice > .icon { color: var(--mesh-text-muted); }
      .choice__icon { width: 46px; height: 46px; flex: none; display: grid; place-items: center; border-radius: 14px; background: var(--mesh-surface-sunken); color: var(--mesh-accent-text); }
      .choice__text { flex: 1; min-width: 0; display: grid; gap: 2px; }
      .choice__text b { font-size: 15.5px; font-weight: 700; }
      .choice__text small { font-size: 12.5px; line-height: 1.4; color: var(--mesh-text-muted); }
      .choice--new-radio { padding: 18px 14px; border-color: color-mix(in srgb, var(--mesh-accent) 55%, transparent); background: linear-gradient(135deg, color-mix(in srgb, var(--mesh-accent) 16%, var(--mesh-surface)), color-mix(in srgb, var(--mesh-accent-secondary) 16%, var(--mesh-surface))); box-shadow: 0 16px 34px -24px var(--mesh-accent); }
      .choice--new-radio .choice__icon { color: var(--mesh-on-accent); background: linear-gradient(135deg, var(--mesh-accent), var(--mesh-accent-secondary)); }
      .choice--new-radio .choice__text b { font-size: 17px; }
      .problem { margin: 0; display: flex; gap: 8px; align-items: flex-start; padding: 9px 12px; border-radius: 12px; font-size: 12.5px; line-height: 1.45; background: color-mix(in srgb, var(--mesh-warning) 14%, transparent); border: 1px solid color-mix(in srgb, var(--mesh-warning) 45%, transparent); }
      .problem .icon { color: var(--mesh-warning); margin-top: 1px; }
      .network summary { font-size: 12.5px; font-weight: 600; color: var(--mesh-text-muted); cursor: pointer; }
      .network summary:hover { color: var(--mesh-text); }
      .network__form { display: flex; align-items: flex-end; gap: 8px; margin-top: 10px; }
      .field { display: grid; gap: 5px; min-width: 0; }
      .field--grow { flex: 1; }
      .field--port { width: 96px; }
      .field__label { font-size: 12px; font-weight: 600; color: var(--mesh-text-muted); }
      input[type='text'] { width: 100%; min-width: 0; padding: 9px 10px; border-radius: 10px; border: 1px solid var(--mesh-border); background: var(--mesh-surface-sunken); color: var(--mesh-text); font: inherit; font-size: 13.5px; }
      input:focus-visible { outline: none; border-color: color-mix(in srgb, var(--mesh-accent) 70%, transparent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--mesh-accent) 18%, transparent); }
      .outline-button { border: 1px solid var(--mesh-border); border-radius: 10px; padding: 9px 16px; font-size: 13px; font-weight: 600; background: transparent; color: var(--mesh-text); cursor: pointer; }
      .outline-button:hover:not(:disabled) { border-color: color-mix(in srgb, var(--mesh-accent) 60%, transparent); }
      .outline-button:disabled { opacity: 0.5; cursor: default; }
    `,
  ];
}
