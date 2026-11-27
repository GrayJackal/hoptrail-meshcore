import { css } from 'lit';

export const dashboardSharedStyles = css`
  :host {
    --mesh-accent: #22d3ee;
    --mesh-accent-strong: #0891b2;
    --mesh-accent-secondary: #a78bfa;
    --mesh-accent-text: #0e7490;
    --mesh-on-accent: #04222b;
    --mesh-surface: var(--ha-card-background, var(--card-background-color, #ffffff));
    --mesh-surface-raised: color-mix(in srgb, var(--primary-text-color, #111827) 5%, var(--mesh-surface));
    --mesh-surface-sunken: color-mix(in srgb, var(--primary-text-color, #111827) 3%, var(--mesh-surface));
    --mesh-border: color-mix(in srgb, var(--primary-text-color, #111827) 12%, transparent);
    --mesh-text: var(--primary-text-color, #111827);
    --mesh-text-muted: var(--secondary-text-color, #6b7280);
    --mesh-danger: #ef4444;
    --mesh-success: #22c55e;
    --mesh-warning: #f59e0b;
    --mesh-radius-large: 20px;
    --mesh-radius-medium: 14px;
    --mesh-radius-small: 10px;
    --mesh-shadow: 0 10px 30px -18px rgba(0, 0, 0, 0.45);
    --mesh-ease-out: cubic-bezier(0.22, 1, 0.36, 1);
    color: var(--mesh-text);
    font-family: var(--ha-font-family-body, var(--paper-font-body1_-_font-family, 'Roboto', 'Segoe UI', system-ui, sans-serif));
    box-sizing: border-box;
  }
  :host([dark]) {
    --mesh-accent-text: #67e8f9;
    --mesh-surface-raised: color-mix(in srgb, #ffffff 6%, var(--mesh-surface));
    --mesh-surface-sunken: color-mix(in srgb, #000000 18%, var(--mesh-surface));
    --mesh-border: color-mix(in srgb, #ffffff 11%, transparent);
    --mesh-shadow: 0 14px 40px -20px rgba(0, 0, 0, 0.9);
  }
  *, *::before, *::after {
    box-sizing: border-box;
  }
  .icon {
    display: block;
    flex: none;
  }
  .panel {
    background: var(--mesh-surface);
    border: 1px solid var(--mesh-border);
    border-radius: var(--mesh-radius-large);
    box-shadow: var(--mesh-shadow);
    overflow: hidden;
  }
  button {
    font: inherit;
    color: inherit;
  }
  .icon-button {
    display: inline-grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 12px;
    border: 1px solid var(--mesh-border);
    background: color-mix(in srgb, var(--mesh-surface) 82%, transparent);
    color: var(--mesh-text);
    cursor: pointer;
    transition: transform 0.18s var(--mesh-ease-out), background 0.18s, border-color 0.18s, color 0.18s;
    -webkit-tap-highlight-color: transparent;
  }
  .icon-button:hover {
    border-color: color-mix(in srgb, var(--mesh-accent) 60%, transparent);
    color: var(--mesh-accent-text);
    transform: translateY(-1px);
  }
  .icon-button:active {
    transform: scale(0.94);
  }
  .icon-button[aria-pressed='true'] {
    background: color-mix(in srgb, var(--mesh-accent) 18%, var(--mesh-surface));
    border-color: color-mix(in srgb, var(--mesh-accent) 65%, transparent);
    color: var(--mesh-accent-text);
  }
  :focus-visible {
    outline: 2px solid var(--mesh-accent);
    outline-offset: 2px;
  }
  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--mesh-text-muted);
    flex: none;
  }
  .status-dot[data-state='online'] {
    background: var(--mesh-success);
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--mesh-success) 70%, transparent);
    animation: status-dot-pulse 2.4s ease-out infinite;
  }
  .status-dot[data-state='offline'] {
    background: var(--mesh-danger);
  }
  .status-dot[data-state='pending'] {
    background: var(--mesh-warning);
  }
  @keyframes status-dot-pulse {
    0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--mesh-success) 65%, transparent); }
    70% { box-shadow: 0 0 0 7px transparent; }
    100% { box-shadow: 0 0 0 0 transparent; }
  }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
      animation-duration: 0.001s !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.001s !important;
    }
  }
`;

const systemDarkModeQuery = window.matchMedia('(prefers-color-scheme: dark)');

// Returns a function that stops the updates.
export function followSystemDarkMode(element, runAfterChange = () => {}) {
  const applyDarkMode = () => {
    element.toggleAttribute('dark', systemDarkModeQuery.matches);
    runAfterChange();
  };
  applyDarkMode();
  systemDarkModeQuery.addEventListener('change', applyDarkMode);
  return () => systemDarkModeQuery.removeEventListener('change', applyDarkMode);
}
