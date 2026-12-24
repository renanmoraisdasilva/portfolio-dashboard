<script setup lang="ts">
import { computed, ref } from 'vue';
import { formatMoney, parseMoney } from '@portfolio-dashboard/shared';
import { useDashboardStore, type Currency } from '../../stores/dashboard';
import { useToast } from '../../composables/useToast';
import ConfirmDialog from '../ui/ConfirmDialog.vue';
import UiIcon from '../ui/UiIcon.vue';
import { cashEntryText } from './cashEntryText';

const store = useDashboardStore();
const { show } = useToast();

// ---- Cash entries ----
const entryAmount = ref('');
const entryDate = ref('');

async function submitEntry(): Promise<void> {
  const message = await store.addCashEntry(entryAmount.value, entryDate.value);
  if (message) {
    show(message, 'error');
    return;
  }
  entryAmount.value = '';
  entryDate.value = '';
}

/** Entries a trade created: the server refuses to delete them alone, so the list says so up front. */
const tradeEntryIds = computed(() => new Set(store.trades.map((t) => t.cashEntryId).filter((id): id is string => !!id)));
const entries = computed(() =>
  store.cashEntryRows.map((row) => ({
    ...row,
    fromTrade: tradeEntryIds.value.has(row.id) || /^Trade:/i.test(row.description),
    text: cashEntryText(row.description, row.amountValue),
  })),
);

type EntryRow = (typeof entries.value)[number];
const pendingEntry = ref<EntryRow | null>(null);

async function deleteEntry(): Promise<void> {
  const row = pendingEntry.value;
  pendingEntry.value = null;
  if (!row) return;
  const message = await store.deleteCashEntry(row.id);
  if (message) show(message, 'error');
  else show('Cash entry deleted');
}

// ---- Interest ----
const interestCcy = ref<Currency>('BRL');
const interestMonth = ref('');
const interestAmount = ref('');

const months = (c: Currency) => (c === 'BRL' ? store.interestReaisMonths : store.interestDollarsMonths);
const sum = (c: Currency): number => months(c).reduce((s, m) => s + (Number(m.amount) || 0), 0);
const interestSummary = computed(() => {
  const part = (c: Currency, where: string): string => {
    const n = months(c).length;
    return `${n} month${n === 1 ? '' : 's'} in ${where} (${formatMoney(sum(c), c)})`;
  };
  return `${part('BRL', 'reais')}, ${part('USD', 'dollars')}`;
});
const monthLabel = (month: string): string =>
  new Date(`${month}-15T12:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
const shownMonths = computed(() => months(interestCcy.value));

/**
 * Reais are typed the Brazilian way (1.234,56); show the amount as it will be read.
 * Reads the field itself: a value filled in without typing (autofill) fires `change` but no `input`.
 */
function formatInterestAmount(event: Event): void {
  interestAmount.value = (event.target as HTMLInputElement).value;
  if (interestCcy.value !== 'BRL' || !interestAmount.value.trim()) return;
  interestAmount.value = formatMoney(+parseMoney(interestAmount.value, 'BRL').toFixed(2), 'BRL');
}

async function submitInterest(): Promise<void> {
  const message = await store.addInterestMonth(interestCcy.value, interestMonth.value, interestAmount.value);
  if (message) {
    show(message, 'error');
    return;
  }
  interestMonth.value = '';
  interestAmount.value = '';
}

const pendingMonth = ref<{ currency: Currency; month: string; amount: number } | null>(null);
async function deleteMonth(): Promise<void> {
  const m = pendingMonth.value;
  pendingMonth.value = null;
  if (!m) return;
  await store.deleteInterestMonth(m.currency, m.month);
  show('Interest month deleted');
}

function onInterestToggle(event: Event): void {
  store.interestMonthsCollapsed = !(event.target as HTMLDetailsElement).open;
}
</script>

<template>
  <section class="db-card">
    <header class="db-card-head">
      <h2 class="db-card-title">Cash</h2>
    </header>
    <div class="db-card-body db-form">
      <div class="db-balances num">
        <div class="db-balance">
          <div class="db-balance-label">Reais</div>
          <div class="balance-value">{{ formatMoney(store.cashReais, 'BRL') }}</div>
        </div>
        <div class="db-balance">
          <div class="db-balance-label">Dollars</div>
          <div class="balance-value">{{ formatMoney(store.cashDollars, 'USD') }}</div>
        </div>
      </div>

      <div class="db-cols cols-entry">
        <div class="ui-field">
          <span id="cash-ccy-label" class="ui-label">Currency</span>
          <div class="ui-seg" role="group" aria-labelledby="cash-ccy-label">
            <button
              v-for="c in ['BRL', 'USD'] as const"
              :key="c"
              type="button"
              :class="{ on: store.entryCurrency === c }"
              :aria-pressed="store.entryCurrency === c"
              @click="store.entryCurrency = c"
            >
              {{ c === 'BRL' ? 'R$' : 'US$' }}
            </button>
          </div>
        </div>
        <div class="ui-field">
          <label for="cash-amount" class="ui-label">Amount</label>
          <input id="cash-amount" v-model="entryAmount" class="ui-input num" inputmode="decimal" placeholder="+ or − amount" />
        </div>
        <div class="ui-field">
          <label for="cash-date" class="ui-label">Date</label>
          <input id="cash-date" v-model="entryDate" class="ui-input" type="date" />
        </div>
        <button class="ui-btn ui-btn-primary db-entry-submit" type="button" @click="submitEntry">Add entry</button>
      </div>

      <div class="db-divider"></div>
      <h3 class="db-section-title">
        Entries <span class="db-count">{{ store.cashEntries.length }}</span>
      </h3>
      <div class="db-table-wrap db-in-card">
        <table class="db-table db-stack cash-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Description</th>
              <th class="r">Amount</th>
              <th class="c-act-head"><span class="db-sr">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="entries.length === 0" class="db-empty-row">
              <td colspan="4"><div class="ui-empty">No cash entries yet.</div></td>
            </tr>
            <tr v-for="row in entries" :key="row.id">
              <td class="c-date">{{ row.date }}</td>
              <td class="c-desc">
                <span>{{ row.text }}</span><span v-if="row.fromTrade" class="db-sub">from a trade</span>
              </td>
              <td class="r c-amt" :class="row.positive ? 'positive' : 'negative'">{{ row.amount }}</td>
              <td class="r c-act">
                <button
                  v-if="row.fromTrade"
                  type="button"
                  class="ui-icon-btn"
                  disabled
                  aria-label="Part of a trade: delete the trade instead"
                  title="Part of a trade: delete the trade instead"
                >
                  <UiIcon name="trash" />
                </button>
                <button
                  v-else
                  type="button"
                  class="ui-icon-btn danger"
                  aria-label="Delete cash entry"
                  title="Delete"
                  @click="pendingEntry = row"
                >
                  <UiIcon name="trash" />
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="store.cashEntriesPages > 1" class="db-pager">
        <button
          class="ui-btn ui-btn-secondary ui-btn-sm"
          type="button"
          :disabled="store.cashEntriesPage === 1"
          @click="store.loadCashEntries(store.cashEntriesPage - 1)"
        >
          ‹ Prev
        </button>
        <span>Page {{ store.cashEntriesPage }} of {{ store.cashEntriesPages }}</span>
        <button
          class="ui-btn ui-btn-secondary ui-btn-sm"
          type="button"
          :disabled="store.cashEntriesPage === store.cashEntriesPages"
          @click="store.loadCashEntries(store.cashEntriesPage + 1)"
        >
          Next ›
        </button>
      </div>

      <div class="db-divider"></div>
      <details class="db-more" :open="!store.interestMonthsCollapsed" @toggle="onInterestToggle">
        <summary>
          <UiIcon name="chevron" class="db-more-chevron" />
          Interest <span class="db-count">· {{ interestSummary }}</span>
        </summary>

        <div class="db-cols cols-entry db-interest-form">
          <div class="ui-field">
            <span id="interest-ccy-label" class="ui-label">Currency</span>
            <div class="ui-seg" role="group" aria-labelledby="interest-ccy-label">
              <button
                v-for="c in ['BRL', 'USD'] as const"
                :key="c"
                type="button"
                :class="{ on: interestCcy === c }"
                :aria-pressed="interestCcy === c"
                @click="interestCcy = c"
              >
                {{ c === 'BRL' ? 'R$' : 'US$' }}
              </button>
            </div>
          </div>
          <div class="ui-field">
            <label for="interest-month" class="ui-label">Month</label>
            <input id="interest-month" v-model="interestMonth" class="ui-input" type="month" />
          </div>
          <div class="ui-field">
            <label for="interest-amount" class="ui-label">Amount</label>
            <input
              id="interest-amount"
              v-model="interestAmount"
              class="ui-input num"
              inputmode="decimal"
              placeholder="0.00"
              @change="formatInterestAmount"
            />
          </div>
          <button class="ui-btn ui-btn-secondary db-entry-submit" type="button" @click="submitInterest">Add month</button>
        </div>
        <p class="ui-help db-interest-note">
          {{
            interestCcy === 'BRL'
              ? 'Reais: what 100% of CDI paid on the balance that month.'
              : 'Dollars: interest the dollar balance earned that month.'
          }}
        </p>

        <div class="db-table-wrap db-in-card db-interest-list">
          <table class="db-table">
            <thead>
              <tr>
                <th>Month</th>
                <th class="r">Interest</th>
                <th class="c-act-head"><span class="db-sr">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="shownMonths.length === 0" class="db-empty-row">
                <td colspan="3">
                  <div class="ui-empty">No interest recorded in {{ interestCcy === 'BRL' ? 'reais' : 'dollars' }} yet.</div>
                </td>
              </tr>
              <tr v-for="m in shownMonths" :key="m.month">
                <td>{{ monthLabel(m.month) }}</td>
                <td class="r positive">+{{ formatMoney(Number(m.amount || 0), interestCcy) }}</td>
                <td class="r c-act">
                  <button
                    type="button"
                    class="ui-icon-btn danger"
                    :aria-label="`Delete ${monthLabel(m.month)}`"
                    title="Delete"
                    @click="pendingMonth = { currency: interestCcy, month: m.month, amount: Number(m.amount || 0) }"
                  >
                    <UiIcon name="trash" />
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </details>
    </div>

    <ConfirmDialog
      :open="pendingEntry !== null"
      title="Delete this cash entry?"
      :message="`Your ${pendingEntry?.currency === 'BRL' ? 'reais' : 'dollar'} balance is recalculated without it. This cannot be undone.`"
      :details="
        pendingEntry
          ? [
              ['Date', pendingEntry.date],
              ['Description', pendingEntry.text],
              ['Amount', pendingEntry.amount],
            ]
          : []
      "
      confirm-label="Delete entry"
      @confirm="deleteEntry"
      @cancel="pendingEntry = null"
    />
    <ConfirmDialog
      :open="pendingMonth !== null"
      :title="`Delete ${pendingMonth ? monthLabel(pendingMonth.month) : ''} interest?`"
      message="The month is removed from the interest record. A cash entry you added for it stays."
      :details="
        pendingMonth
          ? [
              ['Month', monthLabel(pendingMonth.month)],
              ['Amount', formatMoney(pendingMonth.amount, pendingMonth.currency)],
            ]
          : []
      "
      confirm-label="Delete month"
      @confirm="deleteMonth"
      @cancel="pendingMonth = null"
    />
  </section>
</template>
