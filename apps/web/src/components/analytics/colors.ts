/**
 * Chart colors for the analytics page, from the validated dark-mode slots
 * (checked with the dataviz palette validator against the card surface
 * #121a2b, in the order they sit next to each other). Color follows the
 * entity: a slice keeps its color whatever else is shown.
 */
export const SERIES_COLORS = {
  portfolio: '#3987e5',
  cdi: '#199e70',
  tbill: '#d95926',
  drawdown: '#d03b3b',
} as const;

/** Asset classes, in stacking order: blue, orange, aqua, yellow, magenta, then neutrals. */
export const CLASS_COLORS: Record<string, string> = {
  crypto: '#3987e5',
  us_equity: '#d95926',
  br_equity: '#199e70',
  gold: '#c98500',
  bond: '#d55181',
  other: '#7b8494',
  cash: '#4b5a72',
};

export const CURRENCY_COLORS: Record<string, string> = {
  USD: '#3987e5',
  BRL: '#d95926',
};

export const POSITIVE = '#3987e5';
export const NEGATIVE = '#e66767';
export const GRID = '#1f2a3e';
export const TICK = '#66758c';
