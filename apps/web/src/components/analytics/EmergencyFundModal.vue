<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { formatMoney, parseMoney, type ReportCurrency } from '@portfolio-dashboard/shared';
import type { EmergencyFundSetting } from '../../stores/analytics';

/**
 * Edits the emergency-fund target. It is saved on the server (so it is the same
 * in every browser and part of the backup) in the currency it was entered in:
 * a target in reais stays fixed in reais while its dollar value moves.
 */
const props = defineProps<{
  open: boolean;
  setting: EmergencyFundSetting;
  /** Cash on hand today, for context, in the page's reporting currency. */
  cashNow: number;
  reportingCurrency: ReportCurrency;
  save: (setting: EmergencyFundSetting) => Promise<string | null>;
}>();
const emit = defineEmits<{ close: [] }>();

const amountText = ref('');
const currency = ref<ReportCurrency>('USD');
const error = ref<string | null>(null);
const saving = ref(false);
const input = ref<HTMLInputElement | null>(null);
const dialog = ref<HTMLElement | null>(null);
let returnFocusTo: HTMLElement | null = null;
/** Set while opening, when the currency comes from the saved setting rather than a click. */
let loadingSetting = false;

watch(
  () => props.open,
  async (open) => {
    if (open) {
      returnFocusTo = document.activeElement as HTMLElement | null;
      loadingSetting = currency.value !== props.setting.currency;
      currency.value = props.setting.currency;
      amountText.value = formatMoney(props.setting.amount, props.setting.currency, 0).replace(/[^\d.,]/g, '');
      error.value = null;
      document.addEventListener('keydown', onKey);
      await nextTick();
      input.value?.focus();
      input.value?.select();
    } else {
      document.removeEventListener('keydown', onKey);
      returnFocusTo?.focus();
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => document.removeEventListener('keydown', onKey));

/** The typed amount, read with the selected currency's separators (R$ 50.000,00 / $50,000.00). Null when it is not a number. */
const parsed = computed<number | null>(() => {
  const text = amountText.value.trim();
  if (!/\d/.test(text) || /-/.test(text)) return null;
  return parseMoney(text, currency.value);
});

const preview = computed(() => (parsed.value == null ? '—' : formatMoney(parsed.value, currency.value, 0)));

// Switching currency keeps the number and rewrites it in the new currency's separators,
// so "50,000" typed as dollars does not turn into R$ 50 (a comma is a decimal in reais).
watch(currency, (next, previous) => {
  if (loadingSetting) {
    loadingSetting = false;
    return;
  }
  const text = amountText.value.trim();
  if (!/\d/.test(text) || !props.open) return;
  const value = parseMoney(text, previous);
  amountText.value = formatMoney(value, next, 0).replace(/[^\d.,]/g, '');
});

async function submit(): Promise<void> {
  if (parsed.value == null) {
    error.value = 'Enter an amount, for example 50000.';
    return;
  }
  saving.value = true;
  error.value = await props.save({ amount: parsed.value, currency: currency.value });
  saving.value = false;
  if (!error.value) emit('close');
}

function onKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    emit('close');
    return;
  }
  // Keep Tab inside the dialog while it is open.
  if (event.key !== 'Tab' || !dialog.value) return;
  const focusable = [...dialog.value.querySelectorAll<HTMLElement>('button:not([disabled]), input')];
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}
</script>

<template>
  <div v-if="open" class="modal" @mousedown.self="emit('close')">
    <div
      ref="dialog"
      class="modal-content an-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="an-ef-title"
      aria-describedby="an-ef-desc"
    >
      <div class="an-modal-head">
        <h2 id="an-ef-title">Emergency fund target</h2>
        <button type="button" class="an-modal-close" aria-label="Close" @click="emit('close')">✕</button>
      </div>
      <p id="an-ef-desc" class="an-modal-desc">
        How much cash you want to keep untouched. Cash above it counts as deployable. You have
        <b>{{ formatMoney(cashNow, reportingCurrency, 0) }}</b> in cash today.
      </p>

      <form class="an-modal-form" novalidate @submit.prevent="submit">
        <div class="an-field">
          <span id="an-ef-ccy" class="an-field-label">Currency</span>
          <div class="an-seg" role="radiogroup" aria-labelledby="an-ef-ccy">
            <button
              v-for="c in ['USD', 'BRL'] as const"
              :key="c"
              type="button"
              role="radio"
              :aria-checked="currency === c"
              :class="{ active: currency === c }"
              @click="currency = c"
            >
              {{ c === 'USD' ? 'US$' : 'R$' }}
            </button>
          </div>
          <small class="an-field-hint">
            {{
              currency === 'BRL'
                ? 'Fixed in reais: its dollar value moves with the exchange rate.'
                : 'Fixed in dollars: its value in reais moves with the exchange rate.'
            }}
          </small>
        </div>

        <label class="an-field">
          <span class="an-field-label">Amount</span>
          <span class="an-input-wrap" :class="{ invalid: error }">
            <span class="an-input-prefix">{{ currency === 'USD' ? '$' : 'R$' }}</span>
            <input
              ref="input"
              v-model="amountText"
              inputmode="decimal"
              autocomplete="off"
              :aria-invalid="!!error"
              aria-describedby="an-ef-preview an-ef-error"
              @input="error = null"
            />
          </span>
          <small id="an-ef-preview" class="an-field-hint">Reads as {{ preview }}</small>
        </label>

        <p v-if="error" id="an-ef-error" class="an-field-error" role="alert">{{ error }}</p>

        <div class="an-modal-actions">
          <button type="button" class="btn btn-secondary" @click="emit('close')">Cancel</button>
          <button type="submit" class="btn btn-primary" :disabled="saving">{{ saving ? 'Saving…' : 'Save target' }}</button>
        </div>
      </form>
    </div>
  </div>
</template>
