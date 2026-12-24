import type { Chart, TooltipModel } from 'chart.js';

export interface SourceBar {
  label: string;
  kind: 'asset' | 'interest';
  open: number;
  realized: number;
  total: number;
}

/**
 * The "Market P/L by source" tooltip, drawn in HTML so it can match the dashboard: the
 * parts of the hovered row in a column (a part that is zero is left out), a divider, and
 * the total coloured by sign. Text goes in through `textContent` only.
 */
export interface TooltipPlacement {
  /**
   * Where the tooltip lives, when not the canvas's own parent: on a phone the chart
   * scrolls sideways inside a strip, and a tooltip inside the strip would be clipped
   * by it. Positions are then worked out against this element.
   */
  host?: HTMLElement | null;
  /** Above the pointer, centred (columns), rather than beside it (rows). */
  above?: boolean;
}

export function renderSourceTooltip(
  chart: Chart,
  tooltip: TooltipModel<'bar'>,
  bars: readonly SourceBar[],
  money: (x: number) => string,
  placement: TooltipPlacement = {},
): void {
  const host = placement.host ?? chart.canvas.parentElement;
  if (!host) return;
  let el = host.querySelector<HTMLDivElement>('.pl-tip');
  if (!el) {
    el = document.createElement('div');
    el.className = 'pl-tip';
    el.setAttribute('role', 'tooltip');
    host.appendChild(el);
  }

  const index = tooltip.dataPoints?.[0]?.dataIndex;
  const bar = index == null ? undefined : bars[index];
  if (tooltip.opacity === 0 || !bar) {
    el.style.opacity = '0';
    return;
  }

  el.replaceChildren();
  const add = (parent: HTMLElement, tag: string, className: string, text?: string): HTMLElement => {
    const node = document.createElement(tag);
    node.className = className;
    if (text != null) node.textContent = text;
    parent.appendChild(node);
    return node;
  };
  add(el, 'div', 'pl-tip-title', bar.label);

  const row = (swatch: 'realized' | 'open', label: string, value: number): void => {
    const r = add(el as HTMLElement, 'div', 'pl-tip-row');
    add(r, 'i', `pl-tip-sw ${swatch}`);
    add(r, 'span', '', label);
    add(r, 'b', '', money(value));
  };
  if (bar.kind === 'interest') {
    row('realized', 'Interest received', bar.realized);
  } else {
    const bothZero = Math.round(bar.realized) === 0 && Math.round(bar.open) === 0;
    if (Math.round(bar.realized) !== 0 || bothZero) row('realized', 'Realized (sales)', bar.realized);
    if (Math.round(bar.open) !== 0) row('open', 'Open (still held)', bar.open);
  }

  const total = add(el, 'div', 'pl-tip-total');
  add(total, 'span', '', 'Total');
  const tone = Math.round(bar.total) === 0 ? '' : bar.total > 0 ? 'up' : 'down';
  add(total, 'b', tone, money(bar.total));
  if (bar.kind === 'interest') add(el, 'div', 'pl-tip-note', 'Always realized: money received');

  el.style.opacity = '1';
  const width = el.offsetWidth;
  const height = el.offsetHeight;
  // The pointer in the host's coordinates: the canvas may be scrolled inside it.
  let dx = 0;
  let dy = 0;
  if (placement.host) {
    const c = chart.canvas.getBoundingClientRect();
    const h = host.getBoundingClientRect();
    dx = c.left - h.left;
    dy = c.top - h.top;
  }
  const caretX = tooltip.caretX + dx;
  const caretY = tooltip.caretY + dy;
  const room = placement.host ? host.clientWidth : chart.width;
  if (placement.above) {
    // Centred above the column, kept inside the host.
    el.style.left = `${Math.max(0, Math.min(caretX - width / 2, room - width))}px`;
    el.style.top = `${Math.max(0, caretY - height - 18)}px`;
    return;
  }
  // Beside the pointer, flipped left when it would leave the chart.
  const x = caretX + 16 + width > room ? caretX - width - 16 : caretX + 16;
  el.style.left = `${Math.max(0, x)}px`;
  el.style.top = `${Math.max(0, caretY - height / 2)}px`;
}
