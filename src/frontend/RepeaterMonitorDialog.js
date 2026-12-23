import { LitElement, css, html, nothing } from 'lit';
import { mdiAccessPointNetwork, mdiClose, mdiPlay, mdiRadar, mdiRadioTower, mdiRefresh, renderIcon } from './dashboard-icons.js';
import { dashboardSharedStyles, followSystemDarkMode } from './dashboard-shared-styles.js';
import { sharedMeshClient } from './MeshClient.js';
import { sharedNodeDirectory } from './NodeDirectory.js';
import { estimateLithiumCellChargePercent, formatAirTimeShare, formatBatteryVoltage, formatSensorReading, formatUptime, hasBatteryReading } from './repeater-status-format.js';
import { describeReachResultInLines, findReachResultForNeighbour, findRunningReachTestForNeighbour } from './repeater-reach-format.js';
import { findSignalQualityForSnr, formatSnr } from './signal-strength-scale.js';
import { formatElapsedTimeSince } from './time-format.js';

const PASSWORD_MAXIMUM_LENGTH = 15;
const MILLISECONDS_PER_MINUTE = 60000;

// The dialog for the repeater of the user: the login form first, then all the values that the repeater gave.
export class RepeaterMonitorDialog extends LitElement {
  static properties = {
    sessionRevision: { state: true },
    passwordText: { state: true },
    shouldKeepPasswordAfterRestart: { state: true },
    errorText: { state: true },
  };

  constructor() {
    super();
    this.sessionRevision = 0;
    this.passwordText = '';
    this.shouldKeepPasswordAfterRestart = true;
    this.errorText = '';
    this.applySessionChangeToView = () => { this.sessionRevision = sharedMeshClient.revision; };
  }

  connectedCallback() {
    super.connectedCallback();
    this.stopFollowingDarkMode = followSystemDarkMode(this);
    sharedMeshClient.addEventListener('changed', this.applySessionChangeToView);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.stopFollowingDarkMode?.();
    sharedMeshClient.removeEventListener('changed', this.applySessionChangeToView);
  }

  closeDialog() {
    this.dispatchEvent(new CustomEvent('close-repeater-monitor'));
  }

  findNameForPublicKeyPrefix(publicKeyPrefix) {
    return sharedMeshClient.contactNodes.find((contact) => contact.publicKey.startsWith(publicKeyPrefix))?.name
      ?? sharedNodeDirectory.findNodeByPublicKeyPrefix(publicKeyPrefix)?.name
      ?? publicKeyPrefix.toUpperCase();
  }

  async logInToRepeater(event) {
    event.preventDefault();
    this.errorText = '';
    try {
      await sharedMeshClient.runCommand('logInToOwnRepeater', { password: this.passwordText, shouldKeepPasswordAfterRestart: this.shouldKeepPasswordAfterRestart });
      this.passwordText = '';
    } catch (error) {
      this.errorText = error?.message ?? String(error);
    }
  }

  async runMonitorCommand(commandName, parameters = {}) {
    this.errorText = '';
    try {
      await sharedMeshClient.runCommand(commandName, parameters);
    } catch (error) {
      this.errorText = error?.message ?? String(error);
    }
  }

  renderLoginForm(monitor) {
    return html`
      <form class="login" @submit=${this.logInToRepeater}>
        <label class="field"><span class="field__label">Password of the repeater</span>
          <input type="password" autocomplete="off" maxlength=${PASSWORD_MAXIMUM_LENGTH} .value=${this.passwordText} ?disabled=${monitor.isLoggingIn} @input=${(event) => { this.passwordText = event.target.value; }} />
        </label>
        <p class="note">The guest password is enough to read the status.</p>
        ${monitor.canKeepPasswordAfterRestart ? html`<label class="check"><input type="checkbox" .checked=${this.shouldKeepPasswordAfterRestart} @change=${(event) => { this.shouldKeepPasswordAfterRestart = event.target.checked; }} /><span>Keep the password on this computer</span></label>` : nothing}
        ${this.errorText ? html`<p class="error">${this.errorText}</p>` : nothing}
        <div class="actions">
          <button type="button" class="text-button" @click=${this.closeDialog}>Cancel</button>
          <button type="submit" class="primary-button" ?disabled=${monitor.isLoggingIn || !sharedMeshClient.connection.isConnected}>${monitor.isLoggingIn ? 'Logging in…' : 'Log in'}</button>
        </div>
      </form>
    `;
  }

  renderFact(label, valueText) {
    return html`<div class="fact"><span class="fact__label">${label}</span><span class="fact__value">${valueText}</span></div>`;
  }

  renderStatusFacts(monitor) {
    const status = monitor.status;
    const chargePercent = estimateLithiumCellChargePercent(status.batteryMillivolts);
    const batteryText = hasBatteryReading(status) ? `${formatBatteryVoltage(status.batteryMillivolts)}${chargePercent === null ? '' : ` · about ${chargePercent}%`}` : 'No reading';
    return html`
      <section>
        <h3>Power and system</h3>
        <div class="facts">
          ${this.renderFact('Battery', batteryText)}
          ${this.renderFact('Uptime', formatUptime(status.uptimeSeconds))}
          ${monitor.hasAdminRights === null ? nothing : this.renderFact('Logged in as', monitor.hasAdminRights ? 'Admin' : 'Guest')}
          ${status.errorEventFlags ? this.renderFact('Error flags', `0x${status.errorEventFlags.toString(16).padStart(4, '0')}`) : nothing}
        </div>
      </section>
      <section>
        <h3>Radio</h3>
        <div class="facts">
          ${this.renderFact('Noise floor', `${status.noiseFloorDbm} dBm`)}
          ${this.renderFact('Last packet received', `${status.lastRssiDbm} dBm · ${formatSnr(status.lastSnrDb)}`)}
          ${this.renderFact('Transmit airtime', formatAirTimeShare(status.transmitAirTimeSeconds, status.uptimeSeconds))}
          ${status.receiveAirTimeSeconds === null ? nothing : this.renderFact('Receive airtime', formatAirTimeShare(status.receiveAirTimeSeconds, status.uptimeSeconds))}
          ${this.renderFact('Packets that wait for transmission', String(status.transmitQueueLength))}
        </div>
      </section>
      <section>
        <h3>Traffic since the start</h3>
        <div class="facts">
          ${this.renderFact('Received', `${status.packetsReceived.toLocaleString()} (${status.floodPacketsReceived.toLocaleString()} flood, ${status.directPacketsReceived.toLocaleString()} direct)`)}
          ${this.renderFact('Sent', `${status.packetsSent.toLocaleString()} (${status.floodPacketsSent.toLocaleString()} flood, ${status.directPacketsSent.toLocaleString()} direct)`)}
          ${this.renderFact('Duplicates dropped', `${status.floodDuplicates.toLocaleString()} flood, ${status.directDuplicates.toLocaleString()} direct`)}
          ${status.receiveErrors === null ? nothing : this.renderFact('Receive errors', status.receiveErrors.toLocaleString())}
        </div>
      </section>
    `;
  }

  renderSensorReadings(monitor) {
    if (monitor.sensorReadings.length === 0) return nothing;
    return html`
      <section>
        <h3>Sensors</h3>
        <div class="facts">
          ${monitor.sensorReadings.map((sensorReading) => {
            const { label, valueText } = formatSensorReading(sensorReading);
            return this.renderFact(`${label} (channel ${sensorReading.channel})`, valueText);
          })}
        </div>
      </section>
    `;
  }

  renderNeighbours(monitor) {
    if (monitor.neighboursReadAtMs === null) return nothing;
    const shownCountText = monitor.totalNeighbourCount > monitor.neighbours.length ? `the last ${monitor.neighbours.length} of ${monitor.totalNeighbourCount}` : String(monitor.neighbours.length);
    const reachTest = sharedMeshClient.repeaterReachTest;
    const isConnected = sharedMeshClient.connection.isConnected;
    return html`
      <section>
        <div class="section-heading">
          <h3>Neighbours that the repeater hears (${shownCountText})</h3>
          ${monitor.hasAdminRights === false ? nothing : html`<button type="button" class="outline-button" ?disabled=${monitor.isSearchingForNeighbours || !isConnected} title="Ask the repeater to find its neighbours"
            @click=${() => this.runMonitorCommand('searchForNeighboursOfOwnRepeater')}>${renderIcon(mdiRadar, 16)}${monitor.isSearchingForNeighbours ? 'Searching…' : 'Find neighbours'}</button>`}
        </div>
        ${monitor.neighbourSearchProblem ? html`<p class="error">${monitor.neighbourSearchProblem}</p>` : nothing}
        ${monitor.neighbours.length === 0 ? html`<p class="note">The repeater heard no neighbour yet.</p>` : html`
          <div class="neighbours">
            ${monitor.neighbours.map((neighbour) => this.renderNeighbourRow(neighbour, monitor, reachTest, isConnected))}
          </div>
          <p class="note">A reach test sends ${reachTest?.traceCountPerTest ?? 3} packets through the repeater.</p>`}
      </section>
    `;
  }

  renderNeighbourRow(neighbour, monitor, reachTest, isConnected) {
    const name = this.findNameForPublicKeyPrefix(neighbour.publicKeyPrefix);
    const runningTest = findRunningReachTestForNeighbour(reachTest, monitor.repeaterPublicKey, neighbour.publicKeyPrefix);
    const reachLines = describeReachResultInLines({
      reachResult: findReachResultForNeighbour(reachTest, monitor.repeaterPublicKey, neighbour.publicKeyPrefix), runningTest,
      traceCountPerTest: reachTest?.traceCountPerTest, spreadingFactor: sharedMeshClient.companion?.spreadingFactor, textWithoutResult: '',
    });
    return html`
      <div class="neighbour">
        <span class="neighbour__name">${name}${reachLines.map((line) => html`<small>${line}</small>`)}</span>
        <span class="neighbour__snr" style="color:${findSignalQualityForSnr(neighbour.snr).color}" title="SNR of the neighbour at the repeater">${formatSnr(neighbour.snr)}</span>
        <span class="neighbour__heard">${formatElapsedTimeSince(neighbour.lastHeardMs)}</span>
        <button type="button" class="icon-button neighbour__test${runningTest ? ' neighbour__test--running' : ''}" title="Test how well ${name} hears the repeater" ?disabled=${Boolean(reachTest?.runningTest) || !isConnected}
          @click=${() => this.runMonitorCommand('testReachOfOwnRepeaterToNeighbour', { neighbourPublicKeyPrefix: neighbour.publicKeyPrefix })}>${renderIcon(runningTest ? mdiAccessPointNetwork : mdiPlay, 16)}</button>
      </div>
    `;
  }

  renderMonitoredValues(monitor) {
    const intervalMinutes = Math.round(monitor.statusReadIntervalMs / MILLISECONDS_PER_MINUTE);
    const readStateText = monitor.isReadingStatus ? 'Reading the status…' : monitor.statusReadAtMs ? `Read ${formatElapsedTimeSince(monitor.statusReadAtMs)}, then each ${intervalMinutes} minutes.` : 'No status yet.';
    return html`
      <div class="read-state">
        <span>${readStateText}</span>
        <button type="button" class="outline-button" ?disabled=${monitor.isReadingStatus || !sharedMeshClient.connection.isConnected} @click=${() => this.runMonitorCommand('readOwnRepeaterStatusNow')}>${renderIcon(mdiRefresh, 16)}Read again</button>
      </div>
      ${monitor.problem ? html`<p class="error">${monitor.problem}</p>` : nothing}
      ${this.errorText ? html`<p class="error">${this.errorText}</p>` : nothing}
      ${monitor.status ? this.renderStatusFacts(monitor) : nothing}
      ${this.renderSensorReadings(monitor)}
      ${this.renderNeighbours(monitor)}
      <div class="actions actions--spread">
        <button type="button" class="text-button" @click=${() => this.runMonitorCommand('logOutOfOwnRepeater')}>Log out</button>
        <button type="button" class="primary-button" @click=${this.closeDialog}>Close</button>
      </div>
    `;
  }

  render() {
    const monitor = sharedMeshClient.repeaterMonitor;
    const hasRepeater = Boolean(monitor?.repeaterPublicKey);
    return html`
      <div class="backdrop" @click=${(event) => { if (event.target === event.currentTarget) this.closeDialog(); }}>
        <div class="dialog">
          <header class="dialog__header">
            <span class="dialog__title">${renderIcon(mdiRadioTower, 20)}${hasRepeater ? this.findNameForPublicKeyPrefix(monitor.repeaterPublicKey) : 'Your repeater'}</span>
            <button type="button" class="icon-button" title="Close" @click=${this.closeDialog}>${renderIcon(mdiClose, 18)}</button>
          </header>
          ${!hasRepeater ? html`<p class="note">The radio does not have your repeater as a contact.</p>` : monitor.hasLogin ? this.renderMonitoredValues(monitor) : this.renderLoginForm(monitor)}
        </div>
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
        width: min(560px, 100%);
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
      .dialog__header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
      .dialog__title { display: inline-flex; align-items: center; gap: 9px; font-size: 17px; font-weight: 650; min-width: 0; }
      .dialog__title .icon { color: var(--mesh-accent-text); }
      .login { display: grid; gap: 10px; }
      .field { display: grid; gap: 5px; }
      .field__label { font-size: 12px; font-weight: 600; color: var(--mesh-text-muted); }
      input[type='password'] {
        width: 100%;
        padding: 9px 10px;
        border-radius: 10px;
        border: 1px solid var(--mesh-border);
        background: var(--mesh-surface-sunken);
        color: var(--mesh-text);
        font: inherit;
        font-size: 13.5px;
      }
      input:focus-visible { outline: none; border-color: color-mix(in srgb, var(--mesh-accent) 70%, transparent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--mesh-accent) 18%, transparent); }
      .note { margin: 0; font-size: 11.5px; line-height: 1.45; color: var(--mesh-text-muted); }
      .check { display: flex; align-items: center; gap: 9px; font-size: 13.5px; cursor: pointer; }
      .check input { width: 16px; height: 16px; accent-color: var(--mesh-accent-strong); }
      .error { margin: 0; padding: 9px 12px; border-radius: 12px; font-size: 12.5px; background: color-mix(in srgb, var(--mesh-danger) 14%, transparent); border: 1px solid color-mix(in srgb, var(--mesh-danger) 45%, transparent); }
      .read-state { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 12.5px; color: var(--mesh-text-muted); }
      section { display: grid; gap: 6px; }
      h3 { margin: 0; font-size: 10.5px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.09em; color: var(--mesh-accent-text); }
      .facts { border: 1px solid var(--mesh-border); border-radius: var(--mesh-radius-medium); overflow: hidden; }
      .fact { display: flex; justify-content: space-between; gap: 16px; padding: 7px 12px; font-size: 13px; }
      .fact + .fact { border-top: 1px solid var(--mesh-border); }
      .fact__label { color: var(--mesh-text-muted); }
      .fact__value { font-weight: 600; font-variant-numeric: tabular-nums; text-align: right; }
      .neighbours { border: 1px solid var(--mesh-border); border-radius: var(--mesh-radius-medium); overflow: hidden; }
      .section-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
      .neighbour { display: grid; grid-template-columns: minmax(0, 1fr) auto 66px 30px; gap: 10px; padding: 6px 8px 6px 12px; font-size: 13px; align-items: center; }
      .neighbour + .neighbour { border-top: 1px solid var(--mesh-border); }
      .neighbour__name { display: grid; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .neighbour__name small { font-size: 11px; color: var(--mesh-text-muted); overflow: hidden; text-overflow: ellipsis; }
      .neighbour__test { width: 30px; height: 30px; }
      .neighbour__test:disabled { opacity: 0.4; cursor: default; }
      .neighbour__test--running { opacity: 1 !important; color: #f472b6; animation: neighbour-test-pulse 1s ease-in-out infinite alternate; }
      @keyframes neighbour-test-pulse { to { transform: scale(1.15); } }
      .neighbour__snr { font-weight: 650; font-variant-numeric: tabular-nums; }
      .neighbour__heard { color: var(--mesh-text-muted); font-size: 12px; text-align: right; }
      .actions { display: flex; justify-content: flex-end; gap: 10px; }
      .actions--spread { justify-content: space-between; }
      .primary-button { border: none; border-radius: 12px; padding: 10px 22px; font-weight: 650; background: linear-gradient(135deg, var(--mesh-accent), var(--mesh-accent-secondary)); color: var(--mesh-on-accent); cursor: pointer; }
      .primary-button:disabled { opacity: 0.5; cursor: default; }
      .text-button { border: none; background: transparent; color: var(--mesh-text-muted); font-weight: 600; padding: 10px 12px; cursor: pointer; border-radius: 10px; }
      .text-button:hover { color: var(--mesh-text); }
      .outline-button { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--mesh-border); border-radius: 10px; padding: 6px 12px; font-size: 12.5px; font-weight: 600; background: transparent; color: var(--mesh-text); cursor: pointer; white-space: nowrap; }
      .outline-button:hover:not(:disabled) { border-color: color-mix(in srgb, var(--mesh-accent) 60%, transparent); }
      .outline-button:disabled { opacity: 0.5; cursor: default; }
    `,
  ];
}
