import { LitElement, css, html, nothing } from 'lit';
import { mdiCardAccountDetailsOutline, mdiCheck, mdiClose, mdiContentCopy, renderIcon } from './dashboard-icons.js';
import { dashboardSharedStyles, followSystemDarkMode } from './dashboard-shared-styles.js';
import { sharedMeshClient } from './MeshClient.js';

const COPIED_MARK_SHOW_TIME_MS = 2000;
const COPIED_VALUE_PUBLIC_KEY = 'public-key';
const COPIED_VALUE_CONTACT_LINK = 'contact-link';

// The dialog shows what a person needs to add the radio of the user as a contact: the public key and the contact link.
export class OwnContactDialog extends LitElement {
  static properties = {
    sessionRevision: { state: true },
    lastCopiedValue: { state: true },
    errorText: { state: true },
  };

  constructor() {
    super();
    this.sessionRevision = 0;
    this.lastCopiedValue = null;
    this.errorText = '';
    this.copiedMarkTimer = null;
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
    window.clearTimeout(this.copiedMarkTimer);
  }

  closeDialog() {
    this.dispatchEvent(new CustomEvent('close-own-contact'));
  }

  async copyTextToClipboard(text, copiedValue) {
    this.errorText = '';
    try {
      await navigator.clipboard.writeText(text);
      this.lastCopiedValue = copiedValue;
      window.clearTimeout(this.copiedMarkTimer);
      this.copiedMarkTimer = window.setTimeout(() => { this.lastCopiedValue = null; }, COPIED_MARK_SHOW_TIME_MS);
    } catch {
      this.errorText = 'The copy did not work. Select the text and copy it by hand.';
    }
  }

  renderCopyableValue(label, text, copiedValue) {
    const wasCopied = this.lastCopiedValue === copiedValue;
    return html`
      <section>
        <div class="value-heading">
          <h3>${label}</h3>
          <button type="button" class="outline-button" @click=${() => this.copyTextToClipboard(text, copiedValue)}>${renderIcon(wasCopied ? mdiCheck : mdiContentCopy, 15)}${wasCopied ? 'Copied' : 'Copy'}</button>
        </div>
        <div class="value">${text}</div>
      </section>
    `;
  }

  render() {
    const companion = sharedMeshClient.companion;
    return html`
      <div class="backdrop" @click=${(event) => { if (event.target === event.currentTarget) this.closeDialog(); }}>
        <div class="dialog">
          <header class="dialog__header">
            <span class="dialog__title">${renderIcon(mdiCardAccountDetailsOutline, 20)}${companion?.name || 'Your contact'}</span>
            <button type="button" class="icon-button" title="Close" @click=${this.closeDialog}>${renderIcon(mdiClose, 18)}</button>
          </header>
          ${companion ? html`
            <p class="note">A person needs the key or the link to add your radio as a contact.</p>
            ${this.renderCopyableValue('Public key', companion.publicKey, COPIED_VALUE_PUBLIC_KEY)}
            ${companion.contactLink ? this.renderCopyableValue('Contact link', companion.contactLink, COPIED_VALUE_CONTACT_LINK) : nothing}
          ` : html`<p class="note">No radio is connected.</p>`}
          ${this.errorText ? html`<p class="error">${this.errorText}</p>` : nothing}
          <div class="actions"><button type="button" class="primary-button" @click=${this.closeDialog}>Close</button></div>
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
      .dialog__header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
      .dialog__title { display: inline-flex; align-items: center; gap: 9px; font-size: 17px; font-weight: 650; min-width: 0; }
      .dialog__title .icon { color: var(--mesh-accent-text); }
      .note { margin: 0; font-size: 12px; line-height: 1.45; color: var(--mesh-text-muted); }
      .error { margin: 0; padding: 9px 12px; border-radius: 12px; font-size: 12.5px; background: color-mix(in srgb, var(--mesh-danger) 14%, transparent); border: 1px solid color-mix(in srgb, var(--mesh-danger) 45%, transparent); }
      section { display: grid; gap: 6px; }
      .value-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
      h3 { margin: 0; font-size: 10.5px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.09em; color: var(--mesh-accent-text); }
      .value {
        padding: 10px 12px;
        border: 1px solid var(--mesh-border);
        border-radius: var(--mesh-radius-medium);
        background: var(--mesh-surface-sunken);
        font-family: ui-monospace, 'SF Mono', Consolas, monospace;
        font-size: 12.5px;
        line-height: 1.5;
        overflow-wrap: anywhere;
        user-select: all;
      }
      .actions { display: flex; justify-content: flex-end; gap: 10px; }
      .primary-button { border: none; border-radius: 12px; padding: 10px 22px; font-weight: 650; background: linear-gradient(135deg, var(--mesh-accent), var(--mesh-accent-secondary)); color: var(--mesh-on-accent); cursor: pointer; }
      .outline-button { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--mesh-border); border-radius: 10px; padding: 5px 11px; font-size: 12.5px; font-weight: 600; background: transparent; color: var(--mesh-text); cursor: pointer; white-space: nowrap; }
      .outline-button:hover { border-color: color-mix(in srgb, var(--mesh-accent) 60%, transparent); }
    `,
  ];
}
