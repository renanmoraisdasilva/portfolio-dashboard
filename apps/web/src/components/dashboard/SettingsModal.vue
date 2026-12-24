<script setup lang="ts">
import { computed, ref } from 'vue';
import { useDashboardStore } from '../../stores/dashboard';
import { useToast } from '../../composables/useToast';
import { dayText, formatQty, tableMoney, tableSigned } from '../../composables/useDisplayComputeds';
import ConfirmDialog from '../ui/ConfirmDialog.vue';
import UiDialog from '../ui/UiDialog.vue';

/**
 * The shell's dialogs: settings and tools (export, restore, test notification),
 * and the delete-trade confirmation. Mounted by `App.vue`, so they work on every
 * page; their styles are global (`components.css`) for the same reason.
 */
const store = useDashboardStore();
const { show } = useToast();

// ---- Test notification ----
const DEFAULT_MESSAGE = 'Test notification from portfolio-dashboard';
const notifyOpen = ref(false);
const notifyMessage = ref(DEFAULT_MESSAGE);
const notifyBusy = ref(false);

function openNotify(): void {
  notifyMessage.value = DEFAULT_MESSAGE;
  notifyOpen.value = true;
}

async function sendNotify(): Promise<void> {
  notifyBusy.value = true;
  const error = await store.testNotify(notifyMessage.value.trim() || DEFAULT_MESSAGE);
  notifyBusy.value = false;
  notifyOpen.value = false;
  show(error ?? 'Notification sent successfully', error ? 'error' : 'success');
}

// ---- Export ----
async function exportBackup(): Promise<void> {
  const warning = await store.exportData();
  if (warning) show(warning, 'error', 15000);
}

// ---- Restore ----
const fileInput = ref<HTMLInputElement | null>(null);
const pendingFile = ref<File | null>(null);

function onImportFile(event: Event): void {
  const input = event.target as HTMLInputElement;
  pendingFile.value = input.files?.[0] ?? null;
  // Cleared now, so choosing the same file again (after a failure, or a cancel) fires `change` again.
  input.value = '';
}

async function restore(): Promise<void> {
  const file = pendingFile.value;
  pendingFile.value = null;
  if (!file) return;
  const message = await store.importData(file);
  if (message) show(message, 'error', Math.min(20000, 4000 + message.length * 60));
  else show('Data restored from backup', 'success');
}

// ---- Delete trade ----
const pendingTrade = computed(() => {
  const index = store.deleteTradeIndex;
  if (index === null) return null;
  const trade = store.trades[index];
  if (!trade) return null;
  const currency = store.isBRLAsset(trade.symbol) ? 'BRL' : 'USD';
  const entry = trade.cashEntryId ? store.cashEntries.find((e) => e.id === trade.cashEntryId) : undefined;
  const ms = new Date(trade.time).getTime();
  const details: Array<[string, string]> = [
    ['Date', `${dayText(ms)}, ${new Date(ms).toTimeString().slice(0, 5)}`],
    ['Price', trade.price != null ? tableMoney(trade.price, currency) : '—'],
    ['Total', trade.price != null ? tableMoney(trade.qty * trade.price, currency) : '—'],
  ];
  if (entry?.amount != null)
    details.push(['Cash balance change', tableSigned(-entry.amount, entry.currency === 'BRL' ? 'BRL' : 'USD')]);
  const what = `${trade.side === 'buy' ? 'purchase' : 'sale'} of ${formatQty(trade.qty)} ${trade.symbol}`;
  return {
    message: trade.cashEntryId
      ? `The ${what} and the cash entry it created are removed. This cannot be undone.`
      : `The ${what} is removed from your history. This cannot be undone.`,
    details,
  };
});

async function confirmDelete(): Promise<void> {
  const message = await store.confirmDeleteTrade();
  if (message) show(message, 'error', 8000);
  else show('Trade deleted');
}
</script>

<template>
  <UiDialog :open="store.settingsOpen" title="Settings & tools" icon="gear" tone="info" @close="store.settingsOpen = false">
    <p class="ui-dialog-text">Back up or restore your data, and check that notifications reach your phone.</p>
    <div class="ui-tool">
      <div>
        <div class="ui-tool-title">Export a backup</div>
        <div class="ui-tool-sub">Everything, as a JSON file: trades, history, interest, cash, alerts, scenarios</div>
      </div>
      <button type="button" class="ui-btn ui-btn-secondary ui-btn-sm" @click="exportBackup">Export</button>
    </div>
    <div class="ui-tool">
      <div>
        <div class="ui-tool-title">Restore from a backup</div>
        <div class="ui-tool-sub">Replaces your data with the file's; anything not in it is removed</div>
      </div>
      <button type="button" class="ui-btn ui-btn-secondary ui-btn-sm" @click="fileInput?.click()">Choose file…</button>
      <input ref="fileInput" type="file" accept="application/json" hidden @change="onImportFile" />
    </div>
    <div class="ui-tool">
      <div>
        <div class="ui-tool-title">Test notification</div>
        <div class="ui-tool-sub">Sends a message to your ntfy topic</div>
      </div>
      <button type="button" class="ui-btn ui-btn-secondary ui-btn-sm" @click="openNotify">Send…</button>
    </div>
    <template #actions>
      <button type="button" class="ui-btn ui-btn-secondary" @click="store.settingsOpen = false">Done</button>
    </template>
  </UiDialog>

  <ConfirmDialog
    :open="pendingFile !== null"
    icon="restore"
    :title="`Restore from “${pendingFile?.name ?? ''}”?`"
    message="Every trade, snapshot, interest month, cash entry, alert and scenario is replaced by the file's contents. Anything not in the file is removed. This cannot be undone."
    confirm-label="Replace my data"
    @confirm="restore"
    @cancel="pendingFile = null"
  />

  <UiDialog :open="notifyOpen" title="Send a test notification" icon="send" tone="info" @close="notifyOpen = false">
    <p class="ui-dialog-text">Check that alerts reach your phone.</p>
    <div class="ui-field" style="margin-top: 12px">
      <label for="notify-message" class="ui-label">Message</label>
      <input id="notify-message" v-model="notifyMessage" class="ui-input" data-autofocus @keydown.enter="sendNotify" />
    </div>
    <template #actions>
      <button type="button" class="ui-btn ui-btn-secondary" @click="notifyOpen = false">Cancel</button>
      <button type="button" class="ui-btn ui-btn-primary" :disabled="notifyBusy" @click="sendNotify">
        {{ notifyBusy ? 'Sending…' : 'Send' }}
      </button>
    </template>
  </UiDialog>

  <ConfirmDialog
    :open="pendingTrade !== null"
    title="Delete this trade?"
    :message="pendingTrade?.message ?? ''"
    :details="pendingTrade?.details ?? []"
    confirm-label="Delete trade"
    @confirm="confirmDelete"
    @cancel="store.deleteTradeIndex = null"
  />
</template>
