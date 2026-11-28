import { LitElement, css, html, nothing } from 'lit';
import { OPEN_OWN_CONTACT_EVENT, OPEN_RADIO_CHOOSER_EVENT, OPEN_RADIO_SETUP_EVENT, OPEN_REPEATER_MONITOR_EVENT, OPEN_SETTINGS_EVENT } from './dashboard-events.js';
import { sharedMeshClient } from './MeshClient.js';

// The page: the radio chooser first, then the status header on top with the map and the chat below it. The
// settings dialog, the radio setup, the repeater dialog and the contact dialog show over them.
export class DashboardApp extends LitElement {
  static properties = {
    showsSettings: { state: true },
    showsRadioSetup: { state: true },
    showsRepeaterMonitor: { state: true },
    showsOwnContact: { state: true },
    showsRadioChooser: { state: true },
    hasSessionSnapshot: { state: true },
    isBackendReachable: { state: true },
  };

  constructor() {
    super();
    this.showsSettings = false;
    this.isBackendReachable = false;
    this.showsRadioChooser = false;
    this.hasSessionSnapshot = false;
    this.hasOfferedRadioChooserAtStart = false;
    this.openRadioChooser = () => {
      this.showsSettings = false;
      this.showsRadioChooser = true;
    };
    this.showsRadioSetup = false;
    this.showsRepeaterMonitor = false;
    this.openRepeaterMonitor = () => { this.showsRepeaterMonitor = true; };
    this.showsOwnContact = false;
    this.openOwnContact = () => { this.showsOwnContact = true; };
    this.openSettings = () => { this.showsSettings = true; };
    this.openRadioSetup = () => {
      this.showsSettings = false;
      this.showsRadioSetup = true;
    };
    this.applySessionChangeToView = (event) => {
      this.isBackendReachable = sharedMeshClient.isBackendReachable;
      this.hasSessionSnapshot = sharedMeshClient.hasSnapshot;
      // The radio chooser shows first when no radio is chosen, or when the user wants to choose at each start.
      if (event.detail.kind === 'snapshot' && !this.hasOfferedRadioChooserAtStart) {
        this.hasOfferedRadioChooserAtStart = true;
        this.showsRadioChooser = !sharedMeshClient.settings.connection || sharedMeshClient.settings.alwaysOpenChosenRadio === false;
      }
    };
  }

  connectedCallback() {
    super.connectedCallback();
    sharedMeshClient.addEventListener('changed', this.applySessionChangeToView);
    window.addEventListener(OPEN_SETTINGS_EVENT, this.openSettings);
    window.addEventListener(OPEN_RADIO_SETUP_EVENT, this.openRadioSetup);
    window.addEventListener(OPEN_RADIO_CHOOSER_EVENT, this.openRadioChooser);
    window.addEventListener(OPEN_REPEATER_MONITOR_EVENT, this.openRepeaterMonitor);
    window.addEventListener(OPEN_OWN_CONTACT_EVENT, this.openOwnContact);
    sharedMeshClient.connectToBackend();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    sharedMeshClient.removeEventListener('changed', this.applySessionChangeToView);
    window.removeEventListener(OPEN_SETTINGS_EVENT, this.openSettings);
    window.removeEventListener(OPEN_RADIO_SETUP_EVENT, this.openRadioSetup);
    window.removeEventListener(OPEN_RADIO_CHOOSER_EVENT, this.openRadioChooser);
    window.removeEventListener(OPEN_REPEATER_MONITOR_EVENT, this.openRepeaterMonitor);
    window.removeEventListener(OPEN_OWN_CONTACT_EVENT, this.openOwnContact);
  }

  closeRadioSetup() {
    this.showsRadioSetup = false;
    // A radio that answers after its setup needs no second selection.
    if (sharedMeshClient.connection.isConnected) this.showsRadioChooser = false;
  }

  renderDashboardOrRadioChooser() {
    if (!this.hasSessionSnapshot) return nothing;
    if (this.showsRadioChooser) return html`<meshcore-radio-chooser-page @close-radio-chooser=${() => { this.showsRadioChooser = false; }}></meshcore-radio-chooser-page>`;
    return html`
      <div class="page">
        <div class="page__status"><meshcore-status-header></meshcore-status-header></div>
        <div class="page__map"><meshcore-map-panel></meshcore-map-panel></div>
        <div class="page__chat"><meshcore-chat-panel></meshcore-chat-panel></div>
      </div>
    `;
  }

  render() {
    return html`
      ${this.renderDashboardOrRadioChooser()}
      ${this.isBackendReachable ? nothing : html`<div class="offline-banner">The app is not reachable. Trying again…</div>`}
      ${this.showsSettings ? html`<meshcore-settings-dialog @close-settings=${() => { this.showsSettings = false; }}></meshcore-settings-dialog>` : nothing}
      ${this.showsRadioSetup ? html`<meshcore-radio-setup-dialog @close-radio-setup=${this.closeRadioSetup}></meshcore-radio-setup-dialog>` : nothing}
      ${this.showsRepeaterMonitor ? html`<meshcore-repeater-monitor-dialog @close-repeater-monitor=${() => { this.showsRepeaterMonitor = false; }}></meshcore-repeater-monitor-dialog>` : nothing}
      ${this.showsOwnContact ? html`<meshcore-own-contact-dialog @close-own-contact=${() => { this.showsOwnContact = false; }}></meshcore-own-contact-dialog>` : nothing}
    `;
  }

  static styles = css`
    :host {
      display: block;
      box-sizing: border-box;
      padding: 12px;
      height: 100vh;
      min-height: 560px;
    }
    meshcore-radio-chooser-page { margin: -12px; }
    .page {
      display: grid;
      grid-template-columns: minmax(0, 1.75fr) minmax(340px, 1fr);
      grid-template-rows: auto minmax(0, 1fr);
      gap: 12px;
      height: 100%;
    }
    /* The menu of the advert button shows over the map and the chat. */
    .page__status { grid-column: 1 / -1; position: relative; z-index: 1300; }
    .page__map, .page__chat { min-height: 0; min-width: 0; }
    .offline-banner {
      position: fixed;
      left: 50%;
      bottom: 16px;
      transform: translateX(-50%);
      z-index: 1500;
      padding: 9px 16px;
      border-radius: 999px;
      background: #7f1d1d;
      color: #fee2e2;
      font-size: 13px;
      font-weight: 600;
      box-shadow: 0 10px 30px -10px rgba(0, 0, 0, 0.7);
    }
    @media (max-width: 980px) {
      :host { height: auto; }
      .page { grid-template-columns: minmax(0, 1fr); grid-template-rows: none; height: auto; }
      .page__map { height: 62vh; min-height: 420px; }
      .page__chat { height: 80vh; min-height: 480px; }
    }
  `;
}
