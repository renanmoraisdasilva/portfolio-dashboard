<script setup lang="ts">
import { computed, ref } from 'vue';
import { useDashboardStore } from '../../stores/dashboard';
import { useToast } from '../../composables/useToast';
import ConfirmDialog from '../ui/ConfirmDialog.vue';
import UiIcon from '../ui/UiIcon.vue';
import { assetColor } from './assetColors';

const store = useDashboardStore();
const { show } = useToast();

const symbol = ref('');
const alertType = ref<'value' | 'percentage'>('value');
const condition = ref<'below' | 'above'>('below');
const threshold = ref('');
const referencePrice = ref('');

const isPercentage = computed(() => alertType.value === 'percentage');
const thresholdLabel = computed(() => {
  if (isPercentage.value) return 'Change %';
  return symbol.value && store.isBRLAsset(symbol.value) ? 'Threshold (R$)' : 'Threshold ($)';
});

async function create(): Promise<void> {
  const parsed = parseFloat(threshold.value);
  if (!symbol.value || isNaN(parsed)) {
    show('Please fill in all fields', 'error');
    return;
  }
  if (parsed <= 0) {
    show('The threshold must be greater than zero', 'error');
    return;
  }
  const reference = isPercentage.value ? parseFloat(referencePrice.value) : undefined;
  if (isPercentage.value && (isNaN(reference as number) || (reference as number) <= 0)) {
    show('Please enter a valid reference price for percentage-based alerts', 'error');
    return;
  }

  const message = await store.createAlert({
    symbol: symbol.value,
    alert_type: alertType.value,
    threshold: parsed,
    condition: condition.value,
    ...(reference !== undefined ? { reference_price: reference } : {}),
  });
  if (message) {
    show(message, 'error');
    return;
  }
  symbol.value = '';
  threshold.value = '';
  referencePrice.value = '';
  alertType.value = 'value';
  condition.value = 'below';
}

type AlertRow = (typeof store.alertRows)[number];
const pendingAlert = ref<AlertRow | null>(null);

async function remove(): Promise<void> {
  const row = pendingAlert.value;
  pendingAlert.value = null;
  if (!row) return;
  const message = await store.deleteAlert(row.id);
  if (message) show(message, 'error');
  else show('Alert deleted');
}

const colorOf = (symbol: string): string => assetColor(symbol, store.symbolDetails);
const assetName = (symbol: string): string => store.symbolDetails[symbol]?.name ?? '';

async function dismiss(id: string): Promise<void> {
  const message = await store.dismissAlert(id);
  if (message) show(message, 'error');
}
</script>

<template>
  <section class="db-card">
    <header class="db-card-head">
      <h2 class="db-card-title">Price alerts</h2>
      <span class="db-card-hint">Notified on your phone through ntfy</span>
    </header>

    <div v-if="store.triggeredRows.length > 0" class="db-card-body db-triggered">
      <div class="ui-notice danger" role="alert">
        <UiIcon name="bell" />
        <div class="db-triggered-list">
          <b>Triggered</b>
          <div v-for="row in store.triggeredRows" :key="row.id" class="alert-item">
            <div class="alert-item-info">
              <strong>{{ row.symbol }}</strong> · {{ row.priceText }}
              <span class="db-sub">{{ row.details }} · Triggered {{ row.triggeredAt }}</span>
            </div>
            <button type="button" class="ui-btn ui-btn-secondary ui-btn-sm" @click="dismiss(row.id)">Dismiss</button>
          </div>
        </div>
      </div>
    </div>

    <div class="db-card-body">
      <div class="db-cols cols-alert" :class="{ 'with-reference': isPercentage }">
        <div class="ui-field">
          <label for="alert-asset" class="ui-label">Asset</label>
          <select id="alert-asset" v-model="symbol" class="ui-select">
            <option value="">Choose an asset…</option>
            <option v-for="s in store.symbolList" :key="s" :value="s">
              {{ assetName(s) ? `${s} · ${assetName(s)}` : s }}
            </option>
          </select>
        </div>
        <div class="ui-field">
          <label for="alert-type" class="ui-label">Type</label>
          <select id="alert-type" v-model="alertType" class="ui-select">
            <option value="value">Price</option>
            <option value="percentage">% change</option>
          </select>
        </div>
        <div class="ui-field">
          <label for="alert-condition" class="ui-label">Condition</label>
          <select id="alert-condition" v-model="condition" class="ui-select">
            <option value="below">Falls below</option>
            <option value="above">Rises above</option>
          </select>
        </div>
        <div class="ui-field">
          <label for="alert-threshold" class="ui-label">{{ thresholdLabel }}</label>
          <input
            id="alert-threshold"
            v-model="threshold"
            type="number"
            class="ui-input num"
            inputmode="decimal"
            placeholder="e.g., 50000 or 10"
            step="0.01"
          />
        </div>
        <div v-if="isPercentage" class="ui-field">
          <label for="alert-reference" class="ui-label">Reference price</label>
          <input
            id="alert-reference"
            v-model="referencePrice"
            type="number"
            class="ui-input num"
            inputmode="decimal"
            placeholder="e.g., 50000"
            step="0.01"
            aria-describedby="alert-reference-help"
          />
        </div>
        <button type="button" class="ui-btn ui-btn-primary db-entry-submit" @click="create">Create alert</button>
      </div>
      <p v-if="isPercentage" id="alert-reference-help" class="ui-help db-alert-help">
        The percentage change is measured from the reference price.
      </p>
    </div>

    <div class="db-divider db-divider-flush"></div>
    <div v-if="store.alertRows.length === 0" class="ui-empty">
      <UiIcon name="bell" />
      <b>No alerts configured yet.</b>Create one above to be notified when a price crosses a threshold.
    </div>
    <ul v-else class="db-alert-list">
      <li v-for="row in store.alertRows" :key="row.id" class="db-alert-row">
        <div class="db-asset">
          <i class="db-dot" :style="{ background: colorOf(row.symbol) }"></i>
          <span>{{ row.symbol }}</span>
        </div>
        <span class="db-alert-label">{{ row.label }}</span>
        <span class="ui-badge" :class="row.isActive ? 'buy' : 'db-badge-muted'">{{ row.isActive ? 'Active' : 'Inactive' }}</span>
        <button
          type="button"
          class="ui-icon-btn danger"
          :aria-label="`Delete the ${row.symbol} alert`"
          title="Delete"
          @click="pendingAlert = row"
        >
          <UiIcon name="trash" />
        </button>
      </li>
    </ul>

    <ConfirmDialog
      :open="pendingAlert !== null"
      title="Delete this alert?"
      message="You will no longer be notified for it. This cannot be undone."
      :details="
        pendingAlert
          ? [
              ['Asset', pendingAlert.symbol],
              ['Alert', pendingAlert.label],
            ]
          : []
      "
      confirm-label="Delete alert"
      @confirm="remove"
      @cancel="pendingAlert = null"
    />
  </section>
</template>
