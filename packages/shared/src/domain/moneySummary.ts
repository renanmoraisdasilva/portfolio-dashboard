/**
 * The dashboard's money summary, with currency handled honestly (FU-1).
 *
 * Every money movement was recorded with the BRL/USD rate of its day
 * (`fx_rate`, US$ per R$). From that:
 *
 * - **Net deposits** are the money you put in, each amount at the rate of the
 *   day it arrived. They do not move with today's rate.
 * - **Market P/L** is what the assets did, each in its own currency: open
 *   positions converted at today's rate, sales at the rate of the sale date,
 *   interest at its month end. Buying BOVA11 with reais is not a currency
 *   event, so no trade carries currency noise.
 * - **Currency effect** is everything the exchange rate did, in one place:
 *   money held in the other currency, valued at today's rate instead of the
 *   rate it arrived at. It is only locked in when money actually changes
 *   currency (buying BTC with reais, converting cash).
 *
 * value = net deposits + market P/L + currency effect, in both views.
 *
 * The currency effect is computed directly from the rates, and the identity is
 * checked: what does not reconcile (a cash entry pointing at a missing trade, a
 * price the ledger disagrees with) is reported as `unreconciled` rather than
 * hidden inside it. Two recording conventions are assumed, not detectable:
 * a trade with no cash entry was funded from outside (so it counts as a
 * deposit), and recorded interest is also inside a cash entry (so a deposit is
 * cash minus interest).
 */
import { createSymbolClassifier, type Currency, type SymbolMap } from './money';
import { monthEndTs } from './performance';
import { createPortfolioCalculator, type ReplayResult } from './portfolio';

export interface SummaryTrade {
  id: string;
  symbol: string;
  side: string;
  qty: number;
  price?: number | null;
  /** ISO time. */
  time: string;
  cash_entry_id?: string | null;
  /** US$ per R$ on the trade's date. */
  fx_rate?: number | null;
}

export interface SummaryCashEntry {
  id: string;
  currency: string;
  amount: number;
  ts: number;
  fx_rate?: number | null;
}

export interface SummaryInterest {
  month: string;
  currency: string;
  amount: number | null;
  fx_rate?: number | null;
}

export interface MoneySummaryInput {
  trades: readonly SummaryTrade[];
  cash: readonly SummaryCashEntry[];
  interest: readonly SummaryInterest[];
  /** Native prices now (BRL assets in reais). */
  prices: Record<string, number>;
  /** US$ per R$ now. */
  rateNow: number;
  symbols: SymbolMap;
}

export interface CurrencyEffectPart {
  /** Net amount in the other currency (R$ in the US$ view, US$ in the R$ view). */
  amount: number;
  /** Weighted rate it arrived at, in reporting-currency units per unit of the other; null when the net amount is ~0. */
  avgRate: number | null;
  effect: number;
}

/** One bar of "Market P/L by source": an asset (open + what its sales realized), or interest in one currency. */
export interface MarketSource {
  key: string;
  label: string;
  kind: 'asset' | 'interest';
  /** The source's own currency. */
  currency: Currency;
  open: number;
  realized: number;
  total: number;
}

export interface MoneySummaryView {
  currency: Currency;
  value: number;
  netDeposits: number;
  /** value − net deposits. */
  totalPnl: number;
  market: { total: number; open: number; realized: number; sales: number; interest: number };
  /** Market P/L split by where it came from; the totals add up to `market.total`. */
  bySource: MarketSource[];
  currencyEffect: {
    total: number;
    /** Rate today, in reporting-currency units per unit of the other currency. */
    rateNow: number;
    /** Money brought into the other currency (deposits, and conversions in or out). */
    broughtIn: CurrencyEffectPart;
    /** Gains booked in the other currency (sales and interest), revalued since. */
    booked: CurrencyEffectPart;
  };
  /** value − net deposits − market P/L − currency effect: zero when the records are consistent. */
  unreconciled: number;
}

export interface MoneySummary {
  USD: MoneySummaryView;
  BRL: MoneySummaryView;
  /** Records with no stored rate, valued at today's rate instead. */
  undatedRecords: number;
}

/** A native amount, when it happened, and the rate (US$ per R$) of that moment. */
export interface DatedFlow {
  ts: number;
  currency: Currency;
  amount: number;
  rate: number;
  /** The asset a sale's realized gain belongs to. */
  symbol?: string;
}
type Flow = DatedFlow;

export interface LedgerFlows {
  /** Money in from outside: cash not belonging to a trade, minus the interest it contains, plus trades nothing paid for. */
  deposits: DatedFlow[];
  /** Money that changed currency inside the portfolio: a trade paid from the other balance (both legs). */
  conversions: DatedFlow[];
  /** What each sale realized, in the asset's own currency, at the sale's rate. */
  bookedSales: DatedFlow[];
  /** Interest, at its month end. */
  bookedInterest: DatedFlow[];
  /** Records with no stored rate, valued at the fallback rate instead. */
  undatedRecords: number;
  replay: ReplayResult;
}

/**
 * Reads the dated ledger into flows. The one reading of the records: the cards, the
 * analytics and the history snapshots all go through it, so they cannot disagree about
 * what counts as a deposit.
 */
export function readLedgerFlows(
  input: Omit<MoneySummaryInput, 'rateNow'> & {
    /** Rate for a record that has none (US$ per R$). */
    rateFallback: number;
    /** Interest is dated at its month end, never later than this. */
    now?: number;
  },
): LedgerFlows {
  const { symbols, prices } = input;
  const now = input.now ?? Date.now();
  const { isBRLNonBond } = createSymbolClassifier(symbols);
  const nativeOf = (symbol: string): Currency => (isBRLNonBond(symbol) ? 'BRL' : 'USD');
  const asCurrency = (c: string): Currency => (c === 'BRL' ? 'BRL' : 'USD');

  let undatedRecords = 0;
  const rateOf = (fx: number | null | undefined): number => {
    if (typeof fx === 'number' && fx > 0) return fx;
    undatedRecords++;
    return input.rateFallback > 0 ? input.rateFallback : 1;
  };

  const trades = input.trades
    .filter((t) => t.symbol !== 'BRLUSD' && Number.isFinite(Date.parse(t.time)))
    .slice()
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  const cashById = new Map(input.cash.map((c) => [c.id, c]));
  const linked = new Set(trades.map((t) => t.cash_entry_id).filter((id): id is string => !!id));

  const deposits: Flow[] = [];
  const conversions: Flow[] = [];
  const bookedSales: Flow[] = [];
  const bookedInterest: Flow[] = [];

  for (const c of input.cash) {
    if (linked.has(c.id) || !Number.isFinite(c.amount)) continue;
    deposits.push({ ts: c.ts, currency: asCurrency(c.currency), amount: c.amount, rate: rateOf(c.fx_rate) });
  }
  for (const m of input.interest) {
    const amount = Number(m.amount) || 0;
    if (amount === 0) continue;
    const ts = Math.min(monthEndTs(m.month) ?? now, now);
    const flow = { ts, currency: asCurrency(m.currency), amount, rate: rateOf(m.fx_rate) };
    // Interest arrives inside a cash entry (how it is recorded here), so it is a gain, not a deposit.
    deposits.push({ ...flow, amount: -amount });
    bookedInterest.push(flow);
  }

  // FIFO, as everywhere else: open lots and what each sale realized, in the asset's own currency.
  const replay = createPortfolioCalculator(symbols).replayTradesWithRealized(
    trades.map((t) => ({ symbol: t.symbol, side: t.side, qty: t.qty, price: t.price ?? null })),
    prices,
  );
  trades.forEach((t, index) => {
    const ts = Date.parse(t.time);
    const native = nativeOf(t.symbol);
    const rate = rateOf(t.fx_rate);
    const signed = (t.side === 'sell' ? -1 : 1) * t.qty * (t.price ?? prices[t.symbol] ?? 0);
    const entry = t.cash_entry_id ? cashById.get(t.cash_entry_id) : undefined;
    if (!entry) {
      // Nothing paid for it: funded from outside, in the asset's own currency.
      if (signed !== 0) deposits.push({ ts, currency: native, amount: signed, rate });
    } else if (asCurrency(entry.currency) !== native) {
      // Paid from (or into) the other balance: that cash left one currency and arrived in the other.
      conversions.push({ ts, currency: asCurrency(entry.currency), amount: entry.amount, rate });
      conversions.push({ ts, currency: native, amount: signed, rate });
    }
    if (t.side === 'sell' && replay.realizedByTradeIndex[index]) {
      bookedSales.push({ ts, currency: native, amount: replay.realizedByTradeIndex[index], rate, symbol: t.symbol });
    }
  });

  return { deposits, conversions, bookedSales, bookedInterest, undatedRecords, replay };
}

/** A flow in the reporting currency, at the rate of its own moment. */
export function convertFlow(f: DatedFlow, rep: Currency): number {
  if (f.currency === rep) return f.amount;
  return rep === 'USD' ? f.amount * f.rate : f.amount / f.rate;
}

/** Net deposits up to and including `ts`, in the reporting currency: each at the rate of its own day. */
export function netDepositsAt(deposits: readonly DatedFlow[], ts: number, rep: Currency): number {
  let total = 0;
  for (const f of deposits) if (f.ts <= ts) total += convertFlow(f, rep);
  return total;
}

const other = (c: Currency): Currency => (c === 'USD' ? 'BRL' : 'USD');

export function computeMoneySummary(input: MoneySummaryInput): MoneySummary {
  const { symbols, prices } = input;
  const r = input.rateNow > 0 ? input.rateNow : 1;
  const { isBRLNonBond } = createSymbolClassifier(symbols);
  const nativeOf = (symbol: string): Currency => (isBRLNonBond(symbol) ? 'BRL' : 'USD');
  const asCurrency = (c: string): Currency => (c === 'BRL' ? 'BRL' : 'USD');

  const { deposits, conversions, bookedSales, bookedInterest, undatedRecords, replay } = readLedgerFlows({
    ...input,
    rateFallback: r,
  });

  // Today's holdings, each in its own currency. A position without a price is valued at cost.
  const valueNative: Record<Currency, number> = { USD: 0, BRL: 0 };
  const openNative: Record<Currency, number> = { USD: 0, BRL: 0 };
  const openBySymbol = new Map<string, number>();
  for (const [symbol, lots] of Object.entries(replay.lots)) {
    const qty = lots.reduce((s, l) => s + l.qty, 0);
    if (qty <= 0) continue;
    const cost = lots.reduce((s, l) => s + l.qty * l.price, 0);
    const price = prices[symbol] > 0 ? prices[symbol] : cost / qty;
    valueNative[nativeOf(symbol)] += qty * price;
    openNative[nativeOf(symbol)] += qty * price - cost;
    openBySymbol.set(symbol, qty * price - cost);
  }
  for (const c of input.cash) {
    if (Number.isFinite(c.amount)) valueNative[asCurrency(c.currency)] += c.amount;
  }

  const view = (rep: Currency): MoneySummaryView => {
    const o = other(rep);
    // Reporting-currency units per unit of `o`, from a rate in US$ per R$.
    const q = (rate: number): number => (rep === 'USD' ? rate : 1 / rate);
    const conv = (f: Flow): number => convertFlow(f, rep);
    const sum = (flows: readonly Flow[]): number => flows.reduce((s, f) => s + conv(f), 0);
    const qNow = q(r);

    const value = valueNative[rep] + valueNative[o] * qNow;
    const netDeposits = sum(deposits);
    const open = openNative[rep] + openNative[o] * qNow;
    const sales = sum(bookedSales);
    const interest = sum(bookedInterest);
    const realized = sales + interest;
    const market = { total: open + realized, open, realized, sales, interest };

    const bySource: MarketSource[] = [];
    const assetSymbols = new Set<string>([...openBySymbol.keys(), ...bookedSales.map((f) => f.symbol as string)]);
    for (const symbol of assetSymbols) {
      const native = nativeOf(symbol);
      const openRep = (openBySymbol.get(symbol) ?? 0) * (native === rep ? 1 : qNow);
      const realizedRep = sum(bookedSales.filter((f) => f.symbol === symbol));
      bySource.push({
        key: symbol,
        label: symbol,
        kind: 'asset',
        currency: native,
        open: openRep,
        realized: realizedRep,
        total: openRep + realizedRep,
      });
    }
    bySource.sort((a, b) => b.total - a.total);
    for (const c of ['BRL', 'USD'] as const) {
      const flows = bookedInterest.filter((f) => f.currency === c);
      if (flows.length === 0) continue;
      const total = sum(flows);
      bySource.push({
        key: `interest-${c}`,
        label: c === 'BRL' ? 'Reais cash (interest)' : 'Dollar cash (interest)',
        kind: 'interest',
        currency: c,
        open: 0,
        realized: total,
        total,
      });
    }

    // The currency effect, directly: money in the other currency at today's rate instead of its own.
    const part = (flows: readonly Flow[]): CurrencyEffectPart => {
      const inOther = flows.filter((f) => f.currency === o);
      const amount = inOther.reduce((s, f) => s + f.amount, 0);
      const atArrival = inOther.reduce((s, f) => s + f.amount * q(f.rate), 0);
      return {
        amount,
        avgRate: Math.abs(amount) > 1e-6 ? atArrival / amount : null,
        effect: amount * qNow - atArrival,
      };
    };
    const broughtIn = part([...deposits, ...conversions]);
    const bookedPart = part([...bookedSales, ...bookedInterest]);
    const fxTotal = broughtIn.effect + bookedPart.effect;

    return {
      currency: rep,
      value,
      netDeposits,
      totalPnl: value - netDeposits,
      market,
      bySource,
      currencyEffect: { total: fxTotal, rateNow: qNow, broughtIn, booked: bookedPart },
      unreconciled: value - netDeposits - market.total - fxTotal,
    };
  };

  const USD = view('USD');
  const BRL = view('BRL');
  return { USD, BRL, undatedRecords };
}
