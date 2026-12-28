export const CENT = 0.01;

export type Currency = 'BRL' | 'USD';

export interface SymbolMeta {
  readonly type?: string;
  readonly denominatedInBRL?: boolean;
  /** Display name, e.g. "Bitcoin". */
  readonly name?: string;
  /** Asset class as configured (`crypto`, `us_equity`, ...); see `assetClassOf`. */
  readonly assetClass?: string;
}

export type SymbolMap = Record<string, SymbolMeta | undefined>;

export interface SymbolClassifier {
  isBRLAsset(this: void, symbol: string): boolean;
  isBRLNonBond(this: void, symbol: string): boolean;
  isBRLBond(this: void, symbol: string): boolean;
  isCurrencyPair(this: void, symbol: string): boolean;
  /** The balances a trade in this asset can settle against. The first is the default. */
  cashSourcesFor(this: void, symbol: string): Currency[];
}

export function createSymbolClassifier(symbols: SymbolMap): SymbolClassifier {
  const isBRLAsset = (symbol: string): boolean => !!symbols[symbol]?.denominatedInBRL;
  const isCurrencyPair = (symbol: string): boolean => symbols[symbol]?.type === 'currency';
  return {
    isBRLAsset,
    isBRLNonBond: (symbol) => isBRLAsset(symbol) && symbols[symbol]?.type !== 'bond',
    isBRLBond: (symbol) => isBRLAsset(symbol) && symbols[symbol]?.type === 'bond',
    isCurrencyPair,
    cashSourcesFor: (symbol) => {
      if (isCurrencyPair(symbol)) return isBRLAsset(symbol) ? ['BRL'] : ['USD', 'BRL'];
      return symbols[symbol]?.type === 'crypto' ? ['USD', 'BRL'] : isBRLAsset(symbol) ? ['BRL'] : ['USD'];
    },
  };
}

export function brlToUSD(amount: number, brlUsdRate: number): number {
  return amount * brlUsdRate;
}

export function usdToBRL(amount: number, brlUsdRate: number): number {
  return amount / brlUsdRate;
}

const formatterCache = new Map<string, Intl.NumberFormat>();

function formatterFor(currency: Currency, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const locale = currency === 'BRL' ? 'pt-BR' : 'en-US';
  const key = `${locale}|${options.style}|${options.currency}|${options.maximumFractionDigits ?? ''}`;
  let formatter = formatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options);
    formatterCache.set(key, formatter);
  }
  return formatter;
}

export function formatMoney(val: number | string | null | undefined, currency: Currency, maxFractionDigits?: number): string {
  const value = typeof val === 'number' ? val : Number(val) || 0;
  const options: Intl.NumberFormatOptions =
    maxFractionDigits == null
      ? { style: 'currency', currency }
      : { style: 'currency', currency, maximumFractionDigits: maxFractionDigits };
  return formatterFor(currency, options).format(value);
}

export function formatSigned(val: number | string | null | undefined, currency: Currency, maxFractionDigits?: number): string {
  const value = typeof val === 'number' ? val : Number(val) || 0;
  const magnitude = formatMoney(Math.abs(value), currency, maxFractionDigits);
  return value >= 0 ? `+${magnitude}` : `-${magnitude}`;
}

export function parseMoney(str: number | string | null | undefined, currency: Currency): number {
  if (!str && str !== 0) return 0;
  if (typeof str === 'number') return str;
  const cleaned = String(str)
    .trim()
    .replace(/\s/g, '')
    .replace(/[^0-9,.-]/g, '');
  if (cleaned === '') return 0;
  // The separator a currency uses for decimals, and the one it groups thousands with.
  const [decimal, group] = currency === 'BRL' ? [',', '.'] : ['.', ','];
  // With only the grouping separator present, it is a decimal point unless every group
  // after it has exactly three digits: `1000.50` in BRL is not 100050, and `10.000` is 10000.
  const isGrouping = new RegExp(`^-?\\d{1,3}(\\${group}\\d{3})+$`).test(cleaned);
  const hasOnlyGroupSeparator = cleaned.includes(group) && !cleaned.includes(decimal);
  if (hasOnlyGroupSeparator && !isGrouping && cleaned.split(group).length === 2) {
    return parseFloat(cleaned.replace(group, '.')) || 0;
  }
  return parseFloat(cleaned.split(group).join('').replace(decimal, '.')) || 0;
}
