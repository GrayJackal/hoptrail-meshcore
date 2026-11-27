import { LitElement, css, html, nothing } from 'lit';
import { mdiAlertOutline, mdiCheckCircleOutline, mdiClose, renderIcon } from './dashboard-icons.js';
import { dashboardSharedStyles, followSystemDarkMode } from './dashboard-shared-styles.js';
import { sharedMeshClient } from './MeshClient.js';
import { NODE_NAME_MAXIMUM_LENGTH, buildPortugueseClientName, readCustomPartOfPortugueseClientName } from './portugal-node-name.js';

export const REGIONAL_PROFILE_MESHCORE_DEFAULT = 'meshcore-default';
export const REGIONAL_PROFILE_PORTUGAL = 'portugal';

const STEP_RADIO = 'radio';
const STEP_FIRMWARE = 'firmware';
const STEP_INSTALL = 'install';
const STEP_CONFIGURE = 'configure';
const STEP_DONE = 'done';
const STEP_TITLES = [[STEP_RADIO, 'Radio'], [STEP_FIRMWARE, 'Firmware'], [STEP_INSTALL, 'Install'], [STEP_CONFIGURE, 'Set up']];
const INSTALL_METHOD_UF2 = 'uf2';
const KEEP_CURRENT_VALUE = 'keep';
const PORTUGAL_DEFAULT_PRESET_TITLE = 'Portugal 868';
const PORTUGAL_HOP_ID_BYTE_COUNT = 2;
const UF2_DRIVE_POLL_INTERVAL_MS = 2000;
const INSTALL_STAGE_TEXTS = {
  downloading: 'Downloading the firmware…',
  connecting: 'Connecting to the bootloader of the board…',
  erasing: 'Erasing the radio…',
  writing: 'Writing the firmware…',
  restarting: 'Restarting the radio…',
  done: 'The firmware is installed.',
};

// A guided setup for a radio: select the board, install or update the MeshCore companion firmware for USB,
// then give the radio its name and its radio settings.
export class RadioSetupDialog extends LitElement {
  static properties = {
    step: { state: true },
    inspection: { state: true },
    isInspecting: { state: true },
    errorText: { state: true },
    selectedBoardId: { state: true },
    isCleanInstall: { state: true },
    hasConfirmedErase: { state: true },
    uf2Drives: { state: true },
    selectedUf2DrivePath: { state: true },
    installProgress: { state: true },
    isInstalling: { state: true },
    radioPresets: { state: true },
    regionalProfile: { state: true },
    nodeName: { state: true },
    customName: { state: true },
    isMobile: { state: true },
    selectedPresetTitle: { state: true },
    selectedHopIdByteCount: { state: true },
    shouldSetClock: { state: true },
    isApplying: { state: true },
    appliedResult: { state: true },
    sessionRevision: { state: true },
  };

  constructor() {
    super();
    this.step = STEP_RADIO;
    this.inspection = null;
    this.isInspecting = false;
    this.errorText = '';
    this.selectedBoardId = '';
    this.isCleanInstall = false;
    this.hasConfirmedErase = false;
    this.uf2Drives = [];
    this.selectedUf2DrivePath = '';
    this.installProgress = null;
    this.isInstalling = false;
    this.radioPresets = [];
    this.regionalProfile = sharedMeshClient.settings.regionalProfile ?? REGIONAL_PROFILE_MESHCORE_DEFAULT;
    this.nodeName = '';
    this.customName = '';
    this.isMobile = false;
    this.selectedPresetTitle = KEEP_CURRENT_VALUE;
    this.selectedHopIdByteCount = KEEP_CURRENT_VALUE;
    this.shouldSetClock = true;
    this.isApplying = false;
    this.appliedResult = null;
    this.sessionRevision = 0;
    this.uf2DrivePollTimer = null;
    this.applySessionChangeToView = (event) => {
      this.sessionRevision = sharedMeshClient.revision;
      if (event.detail.kind === 'firmware-install-progress') this.installProgress = event.detail.progress;
    };
  }

  connectedCallback() {
    super.connectedCallback();
    this.stopFollowingDarkMode = followSystemDarkMode(this);
    sharedMeshClient.addEventListener('changed', this.applySessionChangeToView);
    this.inspectRadio();
    sharedMeshClient.runCommand('listRadioPresets').then(({ presets }) => { this.radioPresets = presets; }).catch(() => {});
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.stopFollowingDarkMode?.();
    sharedMeshClient.removeEventListener('changed', this.applySessionChangeToView);
    window.clearInterval(this.uf2DrivePollTimer);
  }

  closeDialog() {
    if (this.isInstalling) return;
    this.dispatchEvent(new CustomEvent('close-radio-setup'));
  }

  findSelectedBoard() {
    return this.inspection?.boards.find((board) => board.boardId === this.selectedBoardId) ?? null;
  }

  // ---- Step 1: the radio ----

  async inspectRadio() {
    this.isInspecting = true;
    this.errorText = '';
    try {
      this.inspection = await sharedMeshClient.runCommand('inspectRadioForSetup');
      if (!this.selectedBoardId) this.selectedBoardId = this.inspection.matchedBoardId ?? '';
      // An update keeps the identity of the radio. It is correct only over the official firmware.
      this.isCleanInstall = !this.inspection.installedFirmwareIsOfficial;
    } catch (error) {
      this.errorText = `The firmware list is not available: ${error?.message ?? error}`;
    }
    this.isInspecting = false;
  }

  showFirmwareStep() {
    this.step = STEP_FIRMWARE;
    this.errorText = '';
    window.clearInterval(this.uf2DrivePollTimer);
    if (this.findSelectedBoard()?.installMethod === INSTALL_METHOD_UF2) {
      const reloadUf2Drives = async () => {
        try {
          this.uf2Drives = (await sharedMeshClient.runCommand('listUf2BootloaderDrives')).drives;
          if (!this.uf2Drives.some((drive) => drive.drivePath === this.selectedUf2DrivePath)) this.selectedUf2DrivePath = this.uf2Drives[0]?.drivePath ?? '';
        } catch {
          this.uf2Drives = [];
        }
      };
      reloadUf2Drives();
      this.uf2DrivePollTimer = window.setInterval(reloadUf2Drives, UF2_DRIVE_POLL_INTERVAL_MS);
    }
  }

  // ---- Steps 2 and 3: the firmware ----

  async installFirmware() {
    const board = this.findSelectedBoard();
    if (!board) return;
    window.clearInterval(this.uf2DrivePollTimer);
    this.step = STEP_INSTALL;
    this.isInstalling = true;
    this.errorText = '';
    this.installProgress = { stage: 'downloading' };
    try {
      await sharedMeshClient.runCommand('installFirmware', { boardId: board.boardId, isCleanInstall: this.isCleanInstall, uf2DrivePath: board.installMethod === INSTALL_METHOD_UF2 ? this.selectedUf2DrivePath : undefined });
      this.isInstalling = false;
      this.showConfigureStep();
    } catch (error) {
      this.isInstalling = false;
      this.errorText = `The firmware was not installed: ${error?.message ?? error}`;
    }
  }

  // ---- Step 4: the settings of the radio ----

  showConfigureStep() {
    this.step = STEP_CONFIGURE;
    this.errorText = '';
    this.fillSetupFormForProfile(this.regionalProfile);
  }

  fillSetupFormForProfile(regionalProfile) {
    const currentName = sharedMeshClient.companion?.name ?? '';
    const customPart = readCustomPartOfPortugueseClientName(currentName);
    this.nodeName = currentName;
    this.customName = customPart.customName;
    this.isMobile = customPart.isMobile;
    const usesPortugueseConventions = regionalProfile === REGIONAL_PROFILE_PORTUGAL;
    this.selectedPresetTitle = usesPortugueseConventions ? PORTUGAL_DEFAULT_PRESET_TITLE : KEEP_CURRENT_VALUE;
    this.selectedHopIdByteCount = usesPortugueseConventions ? String(PORTUGAL_HOP_ID_BYTE_COUNT) : KEEP_CURRENT_VALUE;
  }

  async selectRegionalProfile(regionalProfile) {
    this.regionalProfile = regionalProfile;
    this.fillSetupFormForProfile(regionalProfile);
    try {
      await sharedMeshClient.runCommand('saveSettingChanges', { regionalProfile });
    } catch {
      // The profile still applies to this setup. The setting is saved at the next change.
    }
  }

  findSelectedPreset() {
    return this.radioPresets.find((preset) => preset.title === this.selectedPresetTitle) ?? null;
  }

  selectRadioPreset(presetTitle) {
    this.selectedPresetTitle = presetTitle;
    const networkHopIdByteCount = this.findSelectedPreset()?.hopIdByteCount;
    if (networkHopIdByteCount) this.selectedHopIdByteCount = String(networkHopIdByteCount);
  }

  buildNameToApply() {
    if (this.regionalProfile !== REGIONAL_PROFILE_PORTUGAL) return this.nodeName.trim();
    const frequencyMhz = this.findSelectedPreset()?.frequencyMhz ?? sharedMeshClient.companion?.frequencyMhz;
    return buildPortugueseClientName({ customName: this.customName, frequencyMhz, isMobile: this.isMobile });
  }

  async applyRadioSetup() {
    const name = this.buildNameToApply();
    if (!name || name.length > NODE_NAME_MAXIMUM_LENGTH) {
      this.errorText = `Give a name of 1 to ${NODE_NAME_MAXIMUM_LENGTH} characters.`;
      return;
    }
    const preset = this.findSelectedPreset();
    this.isApplying = true;
    this.errorText = '';
    try {
      this.appliedResult = await sharedMeshClient.runCommand('applyRadioSetup', {
        name,
        radioSettings: preset ? { frequencyMhz: preset.frequencyMhz, bandwidthKhz: preset.bandwidthKhz, spreadingFactor: preset.spreadingFactor, codingRate: preset.codingRate } : null,
        hopIdByteCount: this.selectedHopIdByteCount === KEEP_CURRENT_VALUE ? null : Number(this.selectedHopIdByteCount),
        shouldSetClock: this.shouldSetClock,
      });
      this.step = STEP_DONE;
    } catch (error) {
      this.errorText = `The setup did not finish: ${error?.message ?? error}`;
    }
    this.isApplying = false;
  }

  // ---- Rendering ----

  render() {
    const activeStepIndex = STEP_TITLES.findIndex(([step]) => step === this.step);
    return html`
      <div class="backdrop">
        <div class="dialog" role="dialog" aria-label="Radio setup">
          <header class="dialog__header">
            <span>Set up or update a radio</span>
            <button class="icon-button" title="Close" ?disabled=${this.isInstalling} @click=${this.closeDialog}>${renderIcon(mdiClose, 18)}</button>
          </header>
          <ol class="steps">
            ${STEP_TITLES.map(([step, title], index) => html`<li data-state=${this.step === STEP_DONE || index < activeStepIndex ? 'done' : index === activeStepIndex ? 'current' : 'waiting'}><span>${index + 1}</span>${title}</li>`)}
          </ol>
          ${this.step === STEP_RADIO ? this.renderRadioStep() : nothing}
          ${this.step === STEP_FIRMWARE ? this.renderFirmwareStep() : nothing}
          ${this.step === STEP_INSTALL ? this.renderInstallStep() : nothing}
          ${this.step === STEP_CONFIGURE ? this.renderConfigureStep() : nothing}
          ${this.step === STEP_DONE ? this.renderDoneStep() : nothing}
          ${this.errorText ? html`<p class="error">${this.errorText}</p>` : nothing}
        </div>
      </div>
    `;
  }

  renderRadioStep() {
    const inspection = this.inspection;
    const connectionSettings = sharedMeshClient.connection.settings;
    const portText = connectionSettings?.kind === 'serial' ? connectionSettings.serialPortPath : connectionSettings ? `${connectionSettings.host}:${connectionSettings.port}` : null;
    const companion = sharedMeshClient.connection.isConnected ? sharedMeshClient.companion : null;
    return html`
      <section>
        <div class="summary">
          <div class="summary__row"><span>Port</span><b>${portText ?? 'No port selected'}</b></div>
          <div class="summary__row"><span>On this port</span><b>${companion ? `${companion.deviceModel || 'MeshCore radio'} – ${companion.name}` : 'No MeshCore companion answers'}</b></div>
          ${companion ? html`<div class="summary__row"><span>Firmware</span><b>${companion.firmwareName || 'unknown'}</b></div>` : nothing}
        </div>
        ${portText ? nothing : html`<p class="note note--warning">${renderIcon(mdiAlertOutline, 16)}Select the USB port of the radio in the settings first.</p>`}
        ${companion ? nothing : html`<p class="note">Select the model of the board.</p>`}
        <label class="field"><span class="field__label">Board</span>
          <select @change=${(event) => { this.selectedBoardId = event.target.value; }}>
            <option value="" ?selected=${!this.selectedBoardId}>${this.isInspecting ? 'Loading the firmware list…' : 'Select the board'}</option>
            ${(inspection?.boards ?? []).map((board) => html`<option value=${board.boardId} ?selected=${board.boardId === this.selectedBoardId}>${board.displayName}</option>`)}
          </select>
        </label>
        ${inspection?.matchedBoardId && inspection.matchedBoardId === this.selectedBoardId ? html`<p class="note note--good">${renderIcon(mdiCheckCircleOutline, 16)}The radio reports this model.</p>` : nothing}
        <p class="note">Firmware for the wrong model can stop the radio from starting.</p>
      </section>
      <div class="actions">
        ${companion ? html`<button class="text-button" @click=${this.showConfigureStep}>Skip the firmware</button>` : html`<span></span>`}
        <button class="primary-button" ?disabled=${!this.selectedBoardId || !portText} @click=${this.showFirmwareStep}>Next</button>
      </div>
    `;
  }

  renderFirmwareStep() {
    const inspection = this.inspection;
    const board = this.findSelectedBoard();
    const isUf2Board = board?.installMethod === INSTALL_METHOD_UF2;
    const companion = sharedMeshClient.connection.isConnected ? sharedMeshClient.companion : null;
    const canInstall = (!this.isCleanInstall || this.hasConfirmedErase || isUf2Board) && (!isUf2Board || this.selectedUf2DrivePath);
    return html`
      <section>
        <div class="summary">
          <div class="summary__row"><span>Board</span><b>${board?.displayName}</b></div>
          <div class="summary__row"><span>Firmware to install</span><b>MeshCore companion for USB ${inspection.release.version}</b></div>
          <div class="summary__row"><span>Released</span><b>${new Date(inspection.release.publishedAt).toLocaleDateString(navigator.language, { day: 'numeric', month: 'long', year: 'numeric' })}</b></div>
        </div>
        ${companion && !inspection.installedFirmwareIsOfficial ? html`<p class="note note--warning">${renderIcon(mdiAlertOutline, 16)}The install replaces “${companion.firmwareName}”.</p>` : nothing}
        ${inspection.installedFirmwareIsCurrent ? html`<p class="note note--good">${renderIcon(mdiCheckCircleOutline, 16)}The radio has this version already.</p>` : nothing}
        ${isUf2Board ? html`
          <p class="note">Press the reset button two times quickly. A drive appears.</p>
          <label class="field"><span class="field__label">Drive of the board</span>
            <select @change=${(event) => { this.selectedUf2DrivePath = event.target.value; }}>
              ${this.uf2Drives.length === 0 ? html`<option value="">Waiting for the drive…</option>` : nothing}
              ${this.uf2Drives.map((drive) => html`<option value=${drive.drivePath} ?selected=${drive.drivePath === this.selectedUf2DrivePath}>${drive.drivePath} – ${drive.boardDescription}</option>`)}
            </select>
          </label>` : html`
          <div class="choices">
            <label class="choice" ?data-selected=${!this.isCleanInstall}>
              <input type="radio" name="install-mode" .checked=${!this.isCleanInstall} @change=${() => { this.isCleanInstall = false; }} />
              <span><b>Update</b><small>Keeps the identity, the contacts and the settings.</small></span>
            </label>
            <label class="choice" ?data-selected=${this.isCleanInstall}>
              <input type="radio" name="install-mode" .checked=${this.isCleanInstall} @change=${() => { this.isCleanInstall = true; }} />
              <span><b>Clean install</b><small>Erases everything. The radio gets a new identity.</small></span>
            </label>
          </div>
          ${this.isCleanInstall ? html`<label class="check"><input type="checkbox" .checked=${this.hasConfirmedErase} @change=${(event) => { this.hasConfirmedErase = event.target.checked; }} /><span>I understand that this erases everything on the radio.</span></label>` : nothing}
          ${!this.isCleanInstall && !inspection.installedFirmwareIsOfficial ? html`<p class="note note--warning">${renderIcon(mdiAlertOutline, 16)}An update over different firmware can fail. Use a clean install.</p>` : nothing}`}
        <p class="note">Do not disconnect the radio during the install.</p>
      </section>
      <div class="actions">
        <button class="text-button" @click=${() => { this.step = STEP_RADIO; }}>Back</button>
        <button class="primary-button" ?disabled=${!canInstall} @click=${this.installFirmware}>${this.isCleanInstall && !isUf2Board ? 'Erase and install' : 'Install'}</button>
      </div>
    `;
  }

  renderInstallStep() {
    const progress = this.installProgress ?? {};
    const writtenPercent = Math.round((progress.writtenFraction ?? 0) * 100);
    return html`
      <section>
        <div class="progress">
          <div class="progress__text">${INSTALL_STAGE_TEXTS[progress.stage] ?? 'Working…'}${progress.stage === 'writing' ? ` ${writtenPercent}%` : ''}</div>
          <div class="progress__track"><div class="progress__bar" ?data-indeterminate=${progress.stage !== 'writing' && progress.stage !== 'done'} style="width:${progress.stage === 'done' ? 100 : progress.stage === 'writing' ? writtenPercent : 100}%"></div></div>
          ${progress.chipDescription ? html`<div class="progress__detail">${progress.chipDescription}</div>` : nothing}
        </div>
        ${this.isInstalling ? html`<p class="note note--warning">${renderIcon(mdiAlertOutline, 16)}Keep the radio connected.</p>` : nothing}
      </section>
      ${this.isInstalling ? nothing : html`<div class="actions"><button class="text-button" @click=${() => { this.step = STEP_FIRMWARE; }}>Back</button><span></span></div>`}
    `;
  }

  renderConfigureStep() {
    const isConnected = sharedMeshClient.connection.isConnected;
    const usesPortugueseConventions = this.regionalProfile === REGIONAL_PROFILE_PORTUGAL;
    const nameToApply = this.buildNameToApply();
    const nameIsTooLong = nameToApply.length > NODE_NAME_MAXIMUM_LENGTH;
    const preset = this.findSelectedPreset();
    const companion = sharedMeshClient.companion;
    return html`
      <section>
        ${isConnected ? nothing : html`<p class="note note--warning">${renderIcon(mdiAlertOutline, 16)}Waiting for the radio to answer… ${sharedMeshClient.connection.problem ?? ''}</p>`}
        <div class="segmented" role="group" aria-label="Conventions">
          <button type="button" aria-pressed=${!usesPortugueseConventions ? 'true' : 'false'} @click=${() => this.selectRegionalProfile(REGIONAL_PROFILE_MESHCORE_DEFAULT)}>MeshCore defaults</button>
          <button type="button" aria-pressed=${usesPortugueseConventions ? 'true' : 'false'} @click=${() => this.selectRegionalProfile(REGIONAL_PROFILE_PORTUGAL)}>Portugal (meshcore.pt)</button>
        </div>
        ${usesPortugueseConventions ? html`
          <div class="field__row">
            <label class="field field--grow"><span class="field__label">Your name or callsign</span><input type="text" maxlength=${NODE_NAME_MAXIMUM_LENGTH} placeholder="Alex" .value=${this.customName} @input=${(event) => { this.customName = event.target.value; }} /></label>
            <label class="check check--inline"><input type="checkbox" .checked=${this.isMobile} @change=${(event) => { this.isMobile = event.target.checked; }} /><span>Mobile</span></label>
          </div>
          <div class="name-preview" ?data-invalid=${nameIsTooLong}><span>Name on the mesh</span><b>${nameToApply || '–'}</b><small>${nameToApply.length}/${NODE_NAME_MAXIMUM_LENGTH}</small></div>
          <p class="note">C8 = 868 MHz, C4 = 433 MHz, /M = mobile.</p>` : html`
          <label class="field"><span class="field__label">Name on the mesh</span><input type="text" maxlength=${NODE_NAME_MAXIMUM_LENGTH} .value=${this.nodeName} @input=${(event) => { this.nodeName = event.target.value; }} /></label>`}
        <label class="field"><span class="field__label">Radio settings</span>
          <select @change=${(event) => this.selectRadioPreset(event.target.value)}>
            <option value=${KEEP_CURRENT_VALUE} ?selected=${this.selectedPresetTitle === KEEP_CURRENT_VALUE}>Keep the settings of the radio${companion ? ` (${companion.frequencyMhz.toFixed(3)} MHz, SF${companion.spreadingFactor})` : ''}</option>
            ${this.radioPresets.map((radioPreset) => html`<option value=${radioPreset.title} ?selected=${radioPreset.title === this.selectedPresetTitle}>${radioPreset.title} – ${radioPreset.frequencyMhz} MHz, ${radioPreset.bandwidthKhz} kHz, SF${radioPreset.spreadingFactor}, CR${radioPreset.codingRate}</option>`)}
          </select>
        </label>
        ${preset ? html`<p class="note">Must match the network near you.</p>` : nothing}
        <label class="field"><span class="field__label">Size of a hop ID in routes</span>
          <select @change=${(event) => { this.selectedHopIdByteCount = event.target.value; }}>
            <option value=${KEEP_CURRENT_VALUE} ?selected=${this.selectedHopIdByteCount === KEEP_CURRENT_VALUE}>Keep the setting of the radio</option>
            ${[1, 2, 3].map((byteCount) => html`<option value=${String(byteCount)} ?selected=${this.selectedHopIdByteCount === String(byteCount)}>${byteCount} ${byteCount === 1 ? 'byte' : 'bytes'}</option>`)}
          </select>
        </label>
        <label class="check"><input type="checkbox" .checked=${this.shouldSetClock} @change=${(event) => { this.shouldSetClock = event.target.checked; }} /><span>Set the clock of the radio from this computer</span></label>
      </section>
      <div class="actions">
        <button class="text-button" @click=${this.closeDialog}>Not now</button>
        <button class="primary-button" ?disabled=${!isConnected || this.isApplying || !nameToApply || nameIsTooLong} @click=${this.applyRadioSetup}>${this.isApplying ? 'Applying…' : 'Apply'}</button>
      </div>
    `;
  }

  renderDoneStep() {
    return html`
      <section class="done">
        <div class="done__icon">${renderIcon(mdiCheckCircleOutline, 44)}</div>
        <div class="done__title">The radio is set up</div>
        <p class="note">${this.appliedResult?.radioRestarts ? 'The radio restarts now.' : ''}</p>
      </section>
      <div class="actions"><span></span><button class="primary-button" @click=${this.closeDialog}>Close</button></div>
    `;
  }

  static styles = [
    dashboardSharedStyles,
    css`
      :host { position: fixed; inset: 0; z-index: 2100; display: block; }
      .backdrop { position: absolute; inset: 0; display: grid; place-items: center; padding: 20px; background: color-mix(in srgb, #020617 62%, transparent); backdrop-filter: blur(5px); animation: backdrop-in 0.2s ease-out; }
      @keyframes backdrop-in { from { opacity: 0; } }
      .dialog { width: min(560px, 100%); max-height: 100%; overflow-y: auto; background: var(--mesh-surface); border: 1px solid var(--mesh-border); border-radius: var(--mesh-radius-large); box-shadow: var(--mesh-shadow); padding: 16px 18px 18px; display: grid; gap: 14px; animation: dialog-in 0.3s var(--mesh-ease-out); }
      @keyframes dialog-in { from { opacity: 0; transform: translateY(16px) scale(0.98); } }
      .dialog__header { display: flex; align-items: center; justify-content: space-between; font-size: 17px; font-weight: 650; }
      .steps { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
      .steps li { display: flex; align-items: center; gap: 7px; padding: 6px 8px; border-radius: 10px; border: 1px solid var(--mesh-border); font-size: 12px; font-weight: 600; color: var(--mesh-text-muted); }
      .steps li span { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; font-size: 11px; background: var(--mesh-surface-raised); border: 1px solid var(--mesh-border); }
      .steps li[data-state='current'] { color: var(--mesh-text); border-color: color-mix(in srgb, var(--mesh-accent) 60%, transparent); }
      .steps li[data-state='current'] span { background: var(--mesh-accent); color: var(--mesh-on-accent); border-color: transparent; }
      .steps li[data-state='done'] span { background: var(--mesh-success); color: #04220f; border-color: transparent; }
      section { display: grid; gap: 10px; }
      .summary { display: grid; gap: 6px; padding: 10px 12px; border-radius: var(--mesh-radius-medium); border: 1px solid var(--mesh-border); background: var(--mesh-surface-raised); }
      .summary__row { display: flex; justify-content: space-between; gap: 12px; font-size: 13px; }
      .summary__row span { color: var(--mesh-text-muted); }
      .summary__row b { font-weight: 600; text-align: right; overflow-wrap: anywhere; }
      .field { display: grid; gap: 5px; min-width: 0; }
      .field--grow { flex: 1; }
      .field__label { font-size: 12px; font-weight: 600; color: var(--mesh-text-muted); }
      .field__row { display: flex; align-items: flex-end; gap: 12px; }
      select, input[type='text'] { width: 100%; min-width: 0; padding: 9px 10px; border-radius: 10px; border: 1px solid var(--mesh-border); background: var(--mesh-surface-sunken); color: var(--mesh-text); font: inherit; font-size: 13.5px; }
      select:focus-visible, input:focus-visible { outline: none; border-color: color-mix(in srgb, var(--mesh-accent) 70%, transparent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--mesh-accent) 18%, transparent); }
      .note { margin: 0; font-size: 12px; line-height: 1.45; color: var(--mesh-text-muted); display: flex; gap: 7px; align-items: flex-start; }
      .note .icon { margin-top: 1px; }
      .note--warning { color: var(--mesh-text); padding: 8px 10px; border-radius: 10px; background: color-mix(in srgb, var(--mesh-warning) 14%, transparent); border: 1px solid color-mix(in srgb, var(--mesh-warning) 45%, transparent); }
      .note--warning .icon { color: var(--mesh-warning); }
      .note--good { color: var(--mesh-text); }
      .note--good .icon { color: var(--mesh-success); }
      .choices { display: grid; gap: 8px; }
      .choice { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border-radius: var(--mesh-radius-medium); border: 1px solid var(--mesh-border); cursor: pointer; }
      .choice[data-selected] { border-color: color-mix(in srgb, var(--mesh-accent) 60%, transparent); background: color-mix(in srgb, var(--mesh-accent) 8%, transparent); }
      .choice input { margin-top: 3px; accent-color: var(--mesh-accent-strong); }
      .choice b { display: block; font-size: 13.5px; }
      .choice small { display: block; font-size: 12px; color: var(--mesh-text-muted); margin-top: 2px; line-height: 1.4; }
      .check { display: flex; align-items: center; gap: 9px; font-size: 13.5px; cursor: pointer; }
      .check--inline { padding-bottom: 9px; }
      .check input { width: 16px; height: 16px; accent-color: var(--mesh-accent-strong); }
      .segmented { display: inline-flex; border: 1px solid var(--mesh-border); border-radius: 10px; overflow: hidden; justify-self: start; }
      .segmented button { border: none; background: transparent; padding: 7px 14px; font-size: 13px; font-weight: 600; color: var(--mesh-text-muted); cursor: pointer; }
      .segmented button[aria-pressed='true'] { background: color-mix(in srgb, var(--mesh-accent) 20%, transparent); color: var(--mesh-text); }
      .name-preview { display: flex; align-items: baseline; gap: 10px; padding: 9px 12px; border-radius: var(--mesh-radius-medium); border: 1px dashed color-mix(in srgb, var(--mesh-accent) 55%, transparent); }
      .name-preview span { font-size: 12px; color: var(--mesh-text-muted); }
      .name-preview b { font-size: 16px; flex: 1; }
      .name-preview small { font-size: 11px; color: var(--mesh-text-muted); font-variant-numeric: tabular-nums; }
      .name-preview[data-invalid] { border-color: var(--mesh-danger); }
      .name-preview[data-invalid] small { color: var(--mesh-danger); font-weight: 700; }
      .progress { display: grid; gap: 8px; padding: 14px 12px; border-radius: var(--mesh-radius-medium); border: 1px solid var(--mesh-border); background: var(--mesh-surface-raised); }
      .progress__text { font-size: 14px; font-weight: 600; font-variant-numeric: tabular-nums; }
      .progress__track { height: 8px; border-radius: 8px; background: var(--mesh-surface-sunken); overflow: hidden; }
      .progress__bar { height: 100%; border-radius: 8px; background: linear-gradient(90deg, var(--mesh-accent), var(--mesh-accent-secondary)); transition: width 0.3s ease; }
      .progress__bar[data-indeterminate] { animation: progress-wait 1.2s ease-in-out infinite; }
      @keyframes progress-wait { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }
      .progress__detail { font-size: 11.5px; color: var(--mesh-text-muted); }
      .done { justify-items: center; text-align: center; padding: 10px 0; }
      .done__icon { color: var(--mesh-success); }
      .done__title { font-size: 17px; font-weight: 650; }
      .error { margin: 0; padding: 9px 12px; border-radius: 12px; font-size: 12.5px; background: color-mix(in srgb, var(--mesh-danger) 14%, transparent); border: 1px solid color-mix(in srgb, var(--mesh-danger) 45%, transparent); }
      .actions { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
      .primary-button { border: none; border-radius: 12px; padding: 10px 22px; font-weight: 650; background: linear-gradient(135deg, var(--mesh-accent), var(--mesh-accent-secondary)); color: var(--mesh-on-accent); cursor: pointer; }
      .primary-button:disabled { opacity: 0.45; cursor: default; }
      .text-button { border: none; background: transparent; color: var(--mesh-text-muted); font-weight: 600; padding: 10px 4px; cursor: pointer; text-align: left; }
      .text-button:hover { color: var(--mesh-text); }
    `,
  ];
}
