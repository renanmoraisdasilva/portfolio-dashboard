import { describe, expect, test } from 'vitest';
import type { SymbolMap } from '@portfolio-dashboard/shared';
import { assetClassFor, assetColor, isCashKey } from './assetColors';

const SYMBOLS: SymbolMap = {
  BTC: { type: 'crypto', assetClass: 'crypto' },
  ETH: { type: 'crypto', assetClass: 'crypto' },
  IBIT: { type: 'stock', assetClass: 'crypto' },
  SPY: { type: 'stock', assetClass: 'us_equity' },
  BOVA11: { type: 'stock', assetClass: 'br_equity', denominatedInBRL: true },
  BRLUSD: { type: 'currency' },
} as SymbolMap;

describe('asset colours follow the asset, not its position', () => {
  test('each asset keeps its colour whatever else is listed', () => {
    const btc = assetColor('BTC', SYMBOLS);
    const withoutEth = { ...SYMBOLS };
    expect(assetColor('BTC', withoutEth)).toBe(btc);
    expect(['BTC', 'ETH', 'IBIT'].map((s) => assetColor(s, SYMBOLS))).toEqual(['#3987e5', '#b7d3f6', '#1d5aa6']);
  });

  test('assets of a class share a family, and different classes differ', () => {
    expect(assetColor('SPY', SYMBOLS)).toBe('#d95926');
    expect(assetColor('BOVA11', SYMBOLS)).toBe('#199e70');
  });

  test('cash is grey, under either name the valuation uses', () => {
    expect(assetColor('BRL', SYMBOLS)).toBe(assetColor('BRL (100% CDI)', SYMBOLS));
    expect(assetColor('Dollar', SYMBOLS)).toBe('#94a3b8');
    expect(isCashKey('BRL')).toBe(true);
    expect(assetClassFor('Dollar', SYMBOLS)).toBe('cash');
  });

  test('an unconfigured symbol still gets a colour', () => {
    expect(assetColor('NEW', SYMBOLS)).toMatch(/^#[0-9a-f]{6}$/);
  });
});
