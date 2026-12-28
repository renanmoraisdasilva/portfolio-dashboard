<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import { useDashboardStore, type Side } from '../../stores/dashboard';
import { useToast } from '../../composables/useToast';
import ConfirmDialog from '../ui/ConfirmDialog.vue';

const store = useDashboardStore();
const { show } = useToast();
const id = useId();

/** A currency pair flips with the cash source; every other asset keeps its own currency. */
const priceCcy = computed(() => (store.isBRLAsset(store.formTradeSymbol) ? 'R$' : 'US$'));
const totalCcy = computed(() => (store.formCashSource === 'BRL' ? 'R$' : 'US$'));
const selling = computed(() => store.formSide === 'sell');
const cashSourceHint = computed(() =>
  store.formCashSources.length > 1
    ? `${store.formSymbol} can settle against either balance`
    : `${store.formSymbol} trades in ${store.formCashSource}`,
);
const assetName = (symbol: string): string => store.symbolDetails[symbol]?.name ?? '';

const zeroAmount = computed(() => (store.formCashSource === 'BRL' ? 'R$ 0' : '$0'));
const zeroSaleOpen = ref(false);

async function submit(): Promise<void> {
  if (store.isZeroPriceSale()) {
    zeroSaleOpen.value = true;
    return;
  }
  await recordTrade();
}

async function confirmZeroSale(): Promise<void> {
  zeroSaleOpen.value = false;
  await recordTrade();
}

async function recordTrade(): Promise<void> {
  const { ok, message } = await store.addTrade();
  if (ok) show(message);
  else show(message, 'error', 5000);
}

function setSide(side: Side): void {
  store.setFormSide(side);
}

function pickAsset(symbol: string): void {
  store.formSymbol = symbol;
  store.syncPriceToSymbol();
}
</script>

<template>
  <section class="db-card">
    <header class="db-card-head">
      <h2 class="db-card-title">Add trade</h2>
    </header>
    <div class="db-card-body db-form trade-grid">
      <div class="db-cols cols-side">
        <div class="ui-field">
          <span :id="`${id}-side`" class="ui-label">Side</span>
          <div class="ui-seg buy-sell" role="group" :aria-labelledby="`${id}-side`">
            <button type="button" class="buy" :class="{ on: !selling }" :aria-pressed="!selling" @click="setSide('buy')">
              Buy
            </button>
            <button type="button" class="sell" :class="{ on: selling }" :aria-pressed="selling" @click="setSide('sell')">
              Sell
            </button>
          </div>
        </div>
        <div class="ui-field">
          <label :for="`${id}-asset`" class="ui-label">Asset</label>
          <select
            :id="`${id}-asset`"
            class="ui-select"
            :value="store.formSymbol"
            @change="pickAsset(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="s in store.symbolList.filter((s) => s !== 'USDBRL')" :key="s" :value="s">
              {{ assetName(s) ? `${s} · ${assetName(s)}` : s }}
            </option>
          </select>
        </div>
      </div>

      <div class="db-cols cols-3">
        <div class="ui-field">
          <label :for="`${id}-qty`" class="ui-label">Quantity</label>
          <input
            :id="`${id}-qty`"
            class="ui-input num"
            type="number"
            inputmode="decimal"
            placeholder="0.0000"
            min="0"
            step="any"
            :value="store.qtyInput"
            @input="store.setQty(($event.target as HTMLInputElement).value)"
          />
        </div>
        <div class="ui-field">
          <label :for="`${id}-price`" class="ui-label">Price</label>
          <div class="ui-affix">
            <span>{{ priceCcy }}</span>
            <input
              :id="`${id}-price`"
              class="ui-input num"
              type="number"
              inputmode="decimal"
              placeholder="0.00"
              min="0"
              step="any"
              :value="store.priceInput"
              @input="store.setPrice(($event.target as HTMLInputElement).value)"
            />
          </div>
        </div>
        <div class="ui-field">
          <label :for="`${id}-date`" class="ui-label">Date</label>
          <input
            :id="`${id}-date`"
            class="ui-input"
            type="date"
            :value="store.tradeDate"
            @change="store.setTradeDate(($event.target as HTMLInputElement).value)"
          />
        </div>
      </div>

      <div class="ui-field">
        <label :for="`${id}-total`" class="ui-label">Total</label>
        <div class="ui-affix">
          <span>{{ totalCcy }}</span>
          <input
            :id="`${id}-total`"
            class="ui-input num"
            type="text"
            inputmode="decimal"
            placeholder="0.00"
            :value="store.totalInput"
            @input="store.setTotal(($event.target as HTMLInputElement).value)"
            @change="store.formatTotal()"
          />
        </div>
        <p class="ui-help">Fill any two of quantity, price and total; the third is calculated.</p>
      </div>

      <div class="ui-field">
        <label :for="`${id}-pct`" class="ui-label">{{ selling ? 'Share of holding' : 'Share of available cash' }}</label>
        <div class="db-slider">
          <input
            :id="`${id}-pct`"
            class="ui-range"
            type="range"
            min="0"
            max="100"
            step="1"
            :value="store.qtyPct"
            @input="store.setQtyPct(Number(($event.target as HTMLInputElement).value) || 0)"
          />
          <span class="db-slider-value num">{{ store.qtyPct }}%</span>
          <button class="ui-btn ui-btn-secondary ui-btn-sm" type="button" @click="store.setQtyPct(100)">Max</button>
        </div>
      </div>

      <div class="db-cols cols-pay">
        <div class="ui-field">
          <span :id="`${id}-cash`" class="ui-label">{{ selling ? 'Receive into' : 'Pay from' }}</span>
          <div class="ui-seg" role="group" :aria-labelledby="`${id}-cash`">
            <button
              v-for="c in ['USD', 'BRL'] as const"
              :key="c"
              type="button"
              :class="{ on: store.formCashSource === c }"
              :aria-pressed="store.formCashSource === c"
              :disabled="!store.formCashSources.includes(c)"
              :title="cashSourceHint"
              @click="store.setCashSource(c)"
            >
              {{ c === 'USD' ? 'US$ cash' : 'R$ cash' }}
            </button>
          </div>
        </div>
        <dl class="db-avail num">
          <dt>{{ selling ? 'Balance' : 'Available' }} US$</dt>
          <dd>{{ store.usd(store.cashDollars) }}</dd>
          <dt>{{ selling ? 'Balance' : 'Available' }} R$</dt>
          <dd>{{ store.brl(store.cashReais) }}</dd>
        </dl>
        <button class="ui-btn ui-btn-primary db-submit" type="button" @click="submit">Add trade</button>
      </div>
    </div>

    <ConfirmDialog
      :open="zeroSaleOpen"
      icon="warn"
      :title="`Sell ${store.qtyInput} ${store.formSymbol} for ${zeroAmount}?`"
      :message="`This records the position as worthless. No cash comes in, and its full cost counts as a realized loss. Sales at ${zeroAmount} are very rare, so check this is what you meant.`"
      :confirm-label="`Record sale at ${zeroAmount}`"
      @confirm="confirmZeroSale"
      @cancel="zeroSaleOpen = false"
    />
  </section>
</template>
