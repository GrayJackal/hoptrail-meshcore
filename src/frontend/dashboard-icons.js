import { html, svg } from 'lit';

export * from '@mdi/js';

export function renderIcon(iconPath, sizePx = 20) {
  return html`<svg class="icon" width=${sizePx} height=${sizePx} viewBox="0 0 24 24" aria-hidden="true">${svg`<path fill="currentColor" d=${iconPath}></path>`}</svg>`;
}

export function buildIconSvgMarkup(iconPath, sizePx = 18) {
  return `<svg width="${sizePx}" height="${sizePx}" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="${iconPath}"></path></svg>`;
}
