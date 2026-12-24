import type { Currency } from '@portfolio-dashboard/shared';

interface Parts {
  open: number;
  realized: number;
}

/**
 * The value axis fitted to the bars, in round steps: gains and losses stack on
 * either side of zero, so the range runs from the deepest stacked loss to the
 * highest stacked gain. `ticks` is roughly how many steps to aim for.
 */
export function fitValueAxis(bars: readonly Parts[], ticks: number): { min: number; max: number; step: number } {
  const lo = Math.min(0, ...bars.map((b) => Math.min(0, b.open) + Math.min(0, b.realized)));
  const hi = Math.max(0, ...bars.map((b) => Math.max(0, b.open) + Math.max(0, b.realized)));
  const raw = (hi - lo) / Math.max(1, ticks) || 1;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * magnitude).find((k) => k >= raw) ?? 10 * magnitude;
  return { min: Math.floor(lo / step) * step, max: Math.ceil(hi / step) * step, step };
}

/** Short money for tight spaces: `$2.3k`, `−R$10k`, `$167`. */
export function compactMoney(value: number, currency: Currency): string {
  const abs = Math.abs(value);
  const symbol = currency === 'USD' ? '$' : 'R$';
  const body = abs >= 1000 ? `${+(abs / 1000).toFixed(1)}k` : abs.toFixed(0);
  return `${value < 0 && Math.round(abs) !== 0 ? '−' : ''}${symbol}${body}`;
}
