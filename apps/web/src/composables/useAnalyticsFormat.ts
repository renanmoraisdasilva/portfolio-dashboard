import { formatMoney, type ReportCurrency } from '@portfolio-dashboard/shared';

/**
 * Display helpers for the analytics page. They only format: every number they
 * receive was computed by the server. Returns arrive as fractions (0.05 = 5%).
 */
const MINUS = '−';

export function fmtPercent(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value * 100).toFixed(digits);
  return (value < 0 && Number(abs) !== 0 ? MINUS : '') + abs + '%';
}

export function fmtSignedPercent(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value * 100).toFixed(digits);
  if (Number(abs) === 0) return abs + '%';
  return (value < 0 ? MINUS : '+') + abs + '%';
}

/** A difference between two returns, in percentage points. */
export function fmtPoints(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value * 100).toFixed(digits);
  if (Number(abs) === 0) return `${abs} pp`;
  return `${value < 0 ? MINUS : '+'}${abs} pp`;
}

export function fmtMoney(value: number | null | undefined, currency: ReportCurrency): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return formatMoney(value, currency, 0).replace('-', MINUS);
}

export function fmtSignedMoney(value: number | null | undefined, currency: ReportCurrency): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const text = formatMoney(Math.abs(value), currency, 0);
  if (Math.round(Math.abs(value)) === 0) return text;
  return (value < 0 ? MINUS : '+') + text;
}

export function fmtShortDate(ts: number | null | undefined): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function fmtLongDate(ts: number | null | undefined): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** `up` for a gain, `down` for a loss, nothing for zero or unknown. */
export function toneOf(value: number | null | undefined): '' | 'up' | 'down' {
  if (value == null || !Number.isFinite(value) || Math.abs(value) < 1e-9) return '';
  return value > 0 ? 'up' : 'down';
}

export function currencyLabel(currency: ReportCurrency): string {
  return currency === 'USD' ? 'US$' : 'R$';
}

export const RISK_LEVEL_LABELS = ['', 'Very low', 'Low', 'Low–medium', 'Medium', 'Medium–high', 'High', 'Very high'];

/** A size of a difference, without a sign: "3.5 pp". */
export function fmtAbsPoints(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${Math.abs(value * 100).toFixed(digits)} pp`;
}
