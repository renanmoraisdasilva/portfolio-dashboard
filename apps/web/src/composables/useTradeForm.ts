import { computed, ref } from 'vue';
import {
  computePctFromQty,
  computeQtyFromPct,
  calculatedTradeField,
  computePriceFromTotal,
  computeQtyFromTotal,
  computeTotal,
  conversionNeedsRate,
  convertCashInput,
  currencyPairSymbol,
  displayPriceFromSpot,
  editTradeField,
  formatMoney,
  localDateString,
  parseMoney,
  tradeTimeFromDate,
  type CashSource,
  type SymbolClassifier,
  type TradeField,
  type TradeFormContext,
  type TradePriceMetaMap,
  type TradeSide,
} from '@portfolio-dashboard/shared';

/**
 * The dashboard's trade-form state and its setters, extracted from
 * `stores/dashboard.ts` (IMPROVEMENT-PLAN 4.1, first slice).
 *
 * It is a composable rather than a Pinia store on purpose. The form's
 * arithmetic needs six things the *dashboard* owns — the symbol classifier,
 * the BRL/USD rate, both balances, the holding a sell is a share of, the price
 * map and its metadata — and a second store would have to be fed every one of
 * them to stay a leaf. As a composable those arrive once, as getters, and
 * nothing here can reach back into the store: no cycle, no load-order trap,
 * and a test can call `useTradeForm` with plain object literals instead of a
 * network harness.
 *
 * The state still belongs to whichever store spreads this return value, so
 * `useDashboardStore().qtyInput` is the same ref this module created — the
 * `.vue` components and their direct writes (`store.formSymbol = 'SPY'`) are
 * unchanged.
 *
 * The arithmetic itself lives in `packages/shared/src/domain/tradeForm.ts`
 * (the one copy shared with the simulator); this module is the stateful edge
 * around it.
 */

/** Everything the form's arithmetic needs from the store that owns it. All getters, so the form never holds a stale snapshot. */
export interface TradeFormDeps {
  /** Classifier deciding a symbol's display currency (`isBRLAsset` etc.). */
  readonly classifier: () => SymbolClassifier;
  /** BRLUSD — one BRL in USD (~0.196). `0` means unknown, not parity. */
  readonly brlUsdRate: () => number;
  /** USD balance the slider spends when the cash source is USD. */
  readonly cashUsd: () => number;
  /** BRL balance the slider spends when the cash source is BRL. */
  readonly cashBrl: () => number;
  /** Current holding, which is what a sell percentage is a percentage of. */
  readonly positionQty: (symbol: string) => number;
  /** Spot price map as the server sent it; a missing symbol reads as `0`. */
  readonly prices: () => Record<string, number>;
  /** Price metadata (`<symbol>_meta`), the server's own BRL quote when it has one. */
  readonly priceMeta: () => TradePriceMetaMap;
}

export function useTradeForm(deps: TradeFormDeps) {
  const formSide = ref<TradeSide>('buy');
  const formSymbol = ref('BTC');
  const chosenCashSource = ref<CashSource>('USD');
  const formCashSources = computed(() => deps.classifier().cashSourcesFor(formSymbol.value));
  // Crypto can use either balance. Anything else has one, whatever was chosen before.
  const formCashSource = computed<CashSource>(() =>
    formCashSources.value.includes(chosenCashSource.value) ? chosenCashSource.value : formCashSources.value[0],
  );
  /**
   * The symbol the trade is actually stored under. A currency pair flips its
   * quote side with the cash source: USD cash buys BRL (BRLUSD); BRL cash buys
   * USD (USDBRL), priced in reais. Every other symbol is unchanged.
   */
  const tradeSymbol = computed(() => currencyPairSymbol(formSymbol.value, formCashSource.value));
  const qtyInput = ref('');
  const priceInput = ref('');
  const tradeDate = ref('');
  // An untouched field only shows a default. Submitting it uses the current time,
  // so a page left open overnight cannot date new trades yesterday.
  let tradeDateEdited = false;
  const totalInput = ref('');
  const qtyPct = ref(0);

  const parsedQty = computed(() => parseFloat(qtyInput.value) || 0);
  const parsedPrice = computed(() => parseFloat(priceInput.value) || 0);

  /**
   * What the form's arithmetic needs, and nothing else: the balance the
   * slider spends, the classifier that decides the price field's currency,
   * and the holding a sell percentage is a share of. Quantity, total and
   * percentage all come from `packages/shared/src/domain/tradeForm.ts` — the
   * one copy of this arithmetic, shared with the simulator's form.
   */
  const formCtx = computed<TradeFormContext>(() => ({
    symbol: tradeSymbol.value,
    side: formSide.value,
    cashSource: formCashSource.value,
    classifier: deps.classifier(),
    brlUsdRate: deps.brlUsdRate(),
    cashUsd: deps.cashUsd(),
    cashBrl: deps.cashBrl(),
    positionQty: deps.positionQty(tradeSymbol.value),
  }));

  const formatQuote = (symbol: string, price: number): string =>
    deps.classifier().isCurrencyPair(symbol) ? String(+price.toFixed(6)) : price.toFixed(2);

  /**
   * The price being typed, or the symbol's market quote when the field is
   * empty — in the currency the field shows. `parsedPrice` stays a plain
   * `parseFloat` because this input is `type="number"`: it holds `169.27`,
   * never `R$169,27`, and `parseMoney` would read a pt-BR thousands
   * separator into it.
   */
  const formPrice = computed(() => {
    const typed = parsedPrice.value;
    if (typed > 0) return typed;
    // A price typed as zero is zero. Only an empty field falls back to the quote.
    if (priceInput.value.trim()) return 0;
    const s = tradeSymbol.value;
    return displayPriceFromSpot(deps.prices()[s] ?? 0, s, deps.classifier(), deps.brlUsdRate(), deps.priceMeta()) ?? 0;
  });

  function totalFromQty(): string {
    return computeTotal(parsedQty.value, formPrice.value, formCtx.value);
  }

  function qtyFromTotal(): string {
    return computeQtyFromTotal(totalInput.value, formPrice.value, formCtx.value);
  }

  function qtyFromPct(pct: number): number {
    return computeQtyFromPct(pct, formPrice.value, formCtx.value);
  }

  function pctFromQty(qty: number): number {
    return computePctFromQty(qty, formPrice.value, formCtx.value);
  }

  let editedFields: TradeField[] = [];

  /** `cleared` is a field the user just emptied: it stays empty, so it can be retyped. */
  function calculateThirdField(cleared?: TradeField): void {
    const calculated = calculatedTradeField(editedFields);
    if (calculated === 'total' && cleared !== 'total') totalInput.value = totalFromQty();
    if (calculated === 'qty' && cleared !== 'qty')
      qtyInput.value = computeQtyFromTotal(totalInput.value, formPrice.value, formCtx.value, 8);
    if (calculated === 'price' && cleared !== 'price')
      priceInput.value = computePriceFromTotal(totalInput.value, parsedQty.value, formCtx.value);
    qtyPct.value = pctFromQty(parsedQty.value);
  }

  function setQty(text: string): void {
    qtyInput.value = text;
    editedFields = editTradeField(editedFields, 'qty', text);
    calculateThirdField(text.trim() ? undefined : 'qty');
  }

  function setPrice(text: string): void {
    priceInput.value = text;
    editedFields = editTradeField(editedFields, 'price', text);
    calculateThirdField(text.trim() ? undefined : 'price');
  }

  function setTotal(text: string): void {
    totalInput.value = text;
    editedFields = editTradeField(editedFields, 'total', text);
    calculateThirdField(text.trim() ? undefined : 'total');
  }

  /** Formats the total once the user has left the field, so it does not fight their typing. */
  function formatTotal(): void {
    const parsed = parseMoney(totalInput.value, formCashSource.value);
    if (parsed && parsed > 0) totalInput.value = formatMoney(parsed, formCashSource.value);
  }

  /** The slider sets a quantity at the current price, and the total follows. */
  function setQtyPct(pct: number): void {
    qtyPct.value = pct;
    qtyInput.value = String(qtyFromPct(pct));
    editedFields = ['qty', 'price'];
    totalInput.value = totalFromQty();
  }

  function syncPriceToSymbol(): void {
    const s = tradeSymbol.value;
    // Always resync, for every symbol: leaving a USD asset's price field
    // alone kept the previous symbol's quote in it, and the total was then
    // computed from a price that belonged to a different asset.
    const spot = displayPriceFromSpot(deps.prices()[s] ?? 0, s, deps.classifier(), deps.brlUsdRate(), deps.priceMeta());
    priceInput.value = spot !== null && spot > 0 ? formatQuote(s, spot) : '';
    editedFields = editedFields.filter((f) => f === 'qty');
    totalInput.value = totalFromQty();
    qtyPct.value = pctFromQty(parsedQty.value);
  }

  function setFormSide(side: TradeSide): void {
    formSide.value = side;
    totalInput.value = totalFromQty();
    qtyPct.value = pctFromQty(parsedQty.value);
  }

  function setCashSource(source: CashSource): void {
    const previous = formCashSource.value;
    if (source === previous || !formCashSources.value.includes(source)) return;
    const previousSymbol = tradeSymbol.value;
    chosenCashSource.value = source;
    const nextSymbol = tradeSymbol.value;
    const rate = deps.brlUsdRate();

    if (previousSymbol !== nextSymbol) {
      // A currency pair changes direction with the cash source: the base unit
      // and the quote swap. Keep the economic amount, converting the quantity
      // to the new base and re-quoting the price in the new currency.
      const qty = parseFloat(qtyInput.value);
      if (qtyInput.value.trim() && Number.isFinite(qty) && rate > 0) {
        const converted = previous === 'BRL' ? qty / rate : qty * rate;
        qtyInput.value = String(+converted.toFixed(8));
      }
      const typedPrice = priceInput.value.trim() ? parseFloat(priceInput.value) : null;
      if (editedFields.includes('price') && typedPrice !== null && typedPrice > 0) {
        priceInput.value = formatQuote(nextSymbol, 1 / typedPrice);
      } else {
        const spot = displayPriceFromSpot(deps.prices()[nextSymbol] ?? 0, nextSymbol, deps.classifier(), rate, deps.priceMeta());
        priceInput.value = spot !== null && spot > 0 ? formatQuote(nextSymbol, spot) : '';
      }
    }

    if (totalInput.value) totalInput.value = convertCashInput(totalInput.value, previous, source, rate);
    qtyPct.value = pctFromQty(parseFloat(qtyInput.value) || 0);
  }

  /** The exact amount leaving the balance, when it is a different currency from the price. */
  function resolvedCashAmount(): number | undefined {
    if (!conversionNeedsRate(formCtx.value)) return undefined;
    const amount = parseMoney(totalInput.value, formCashSource.value);
    return amount && amount > 0 ? amount : undefined;
  }

  function setTradeDate(date: string): void {
    tradeDate.value = date;
    tradeDateEdited = true;
  }

  function resolvedTradeTime(): string | null {
    return tradeDateEdited ? tradeTimeFromDate(tradeDate.value) : new Date().toISOString();
  }

  function resolvedTradePrice(): number | null {
    const typed = priceInput.value ? parseFloat(priceInput.value) : null;
    const s = tradeSymbol.value;
    const prices = deps.prices();
    const rate = deps.brlUsdRate();
    if (deps.classifier().isBRLBond(s)) {
      const meta = deps.priceMeta()[s];
      const brlP =
        typed !== null ? typed : typeof meta?.priceBRL === 'number' ? meta.priceBRL : rate > 0 ? (prices[s] ?? 0) / rate : null;
      return brlP !== null && rate > 0 ? brlP / rate : (prices[s] ?? null);
    }
    return typed !== null ? typed : (prices[s] ?? null);
  }

  /** Returns a function that puts the form back, for a trade the server refuses after the form was cleared. */
  function captureTradeForm(): () => void {
    const saved = {
      symbol: formSymbol.value,
      side: formSide.value,
      cashSource: chosenCashSource.value,
      edited: editedFields,
      qty: qtyInput.value,
      price: priceInput.value,
      date: tradeDate.value,
      dateEdited: tradeDateEdited,
      total: totalInput.value,
      pct: qtyPct.value,
    };
    return () => {
      formSymbol.value = saved.symbol;
      formSide.value = saved.side;
      chosenCashSource.value = saved.cashSource;
      editedFields = saved.edited;
      qtyInput.value = saved.qty;
      priceInput.value = saved.price;
      tradeDate.value = saved.date;
      tradeDateEdited = saved.dateEdited;
      totalInput.value = saved.total;
      qtyPct.value = saved.pct;
    };
  }

  function resetTradeForm(): void {
    formSymbol.value = 'BTC';
    formSide.value = 'buy';
    chosenCashSource.value = 'USD';
    editedFields = [];
    qtyInput.value = '';
    priceInput.value = '';
    tradeDate.value = localDateString();
    tradeDateEdited = false;
    totalInput.value = '';
    qtyPct.value = 0;
  }

  return {
    formSide,
    formSymbol,
    formTradeSymbol: tradeSymbol,
    formCashSource,
    formCashSources,
    qtyInput,
    priceInput,
    tradeDate,
    totalInput,
    qtyPct,
    totalFromQty,
    qtyFromTotal,
    qtyFromPct,
    pctFromQty,
    setQty,
    setQtyPct,
    setPrice,
    setTotal,
    formatTotal,
    syncPriceToSymbol,
    setFormSide,
    setCashSource,
    resolvedTradePrice,
    resolvedCashAmount,
    resolvedTradeTime,
    setTradeDate,
    captureTradeForm,
    resetTradeForm,
  };
}
