import { assetClassOf, type AssetClass, type SymbolMap } from '@portfolio-dashboard/shared';

/**
 * One colour per asset, wherever it appears on the page (allocation, positions,
 * trade history): colour follows the entity, never its position in a list.
 *
 * Each asset class has a family of shades, and an asset's shade is its place in
 * the alphabetical list of its class's configured symbols. So BTC is always the
 * same blue — selling out of ETH, or switching the allocation to "Investments",
 * never repaints it. Crypto is blue, US stocks orange, Brazil green, gold amber,
 * bonds pink, and cash is grey so it reads as "not invested".
 */
const SHADES: Record<AssetClass, readonly string[]> = {
  crypto: ['#3987e5', '#b7d3f6', '#1d5aa6', '#6fa8ee', '#0f3d75'],
  us_equity: ['#d95926', '#f08a5d', '#a8401a'],
  br_equity: ['#199e70', '#4fc49a', '#0f6e4d'],
  gold: ['#c98500', '#eab308'],
  bond: ['#d55181', '#e98bb0'],
  other: ['#9085e9', '#b9b2f2'],
  cash: ['#64748b', '#94a3b8'],
};

/** The valuation's names for the two cash rows, in the allocation and in the positions table. */
const CASH_KEYS: Record<string, number> = { BRL: 0, 'BRL (100% CDI)': 0, Dollar: 1, USD: 1 };

export function isCashKey(key: string): boolean {
  return key in CASH_KEYS;
}

export function assetClassFor(key: string, symbols: SymbolMap): AssetClass {
  return isCashKey(key) ? 'cash' : assetClassOf(key, symbols[key]);
}

export function assetColor(key: string, symbols: SymbolMap): string {
  if (isCashKey(key)) return SHADES.cash[CASH_KEYS[key]];
  const cls = assetClassFor(key, symbols);
  const members = Object.keys(symbols)
    .filter((s) => symbols[s]?.type !== 'currency' && assetClassOf(s, symbols[s]) === cls)
    .sort();
  const shades = SHADES[cls];
  const index = members.indexOf(key);
  return shades[(index < 0 ? members.length : index) % shades.length];
}

/** Display order of the classes: invested first, cash last. */
export const CLASS_ORDER: readonly AssetClass[] = ['crypto', 'us_equity', 'br_equity', 'gold', 'bond', 'other', 'cash'];
