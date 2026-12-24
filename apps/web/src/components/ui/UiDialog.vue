<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useId, watch } from 'vue';
import UiIcon from './UiIcon.vue';
import type { IconName } from './icons';

/**
 * The one dialog every confirmation and panel on the page uses.
 *
 * While open it behaves like a native modal: Escape and a click on the backdrop
 * close it, Tab stays inside it, and focus goes back to whatever opened it. The
 * element marked `data-autofocus` gets focus first — for a destructive action
 * that is Cancel, so Enter can never confirm it by accident.
 */
const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    icon?: IconName;
    tone?: 'danger' | 'info';
  }>(),
  { icon: undefined, tone: 'danger' },
);
const emit = defineEmits<{ close: [] }>();

const panel = ref<HTMLElement | null>(null);
const titleId = `ui-dialog-${useId()}`;
let opener: HTMLElement | null = null;

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea, [tabindex]:not([tabindex="-1"])';

function focusables(): HTMLElement[] {
  return panel.value ? [...panel.value.querySelectorAll<HTMLElement>(FOCUSABLE)] : [];
}

watch(
  () => props.open,
  async (open) => {
    if (open) {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      await nextTick();
      const first = panel.value?.querySelector<HTMLElement>('[data-autofocus]') ?? focusables()[0];
      first?.focus();
    } else {
      restoreFocus();
    }
  },
  { immediate: true },
);

function restoreFocus(): void {
  if (opener?.isConnected) opener.focus();
  opener = null;
}
onBeforeUnmount(restoreFocus);

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.stopPropagation();
    emit('close');
    return;
  }
  if (event.key !== 'Tab') return;
  const items = focusables();
  if (items.length === 0) return;
  const first = items[0];
  const last = items[items.length - 1];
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
  <div v-if="open" class="ui-dialog-backdrop" @mousedown.self="emit('close')" @keydown="onKeydown">
    <div ref="panel" class="ui-dialog" role="dialog" aria-modal="true" :aria-labelledby="titleId">
      <div class="ui-dialog-body">
        <div v-if="icon" class="ui-dialog-icon" :class="{ info: tone === 'info' }"><UiIcon :name="icon" /></div>
        <div :style="icon ? undefined : { gridColumn: '1 / -1' }">
          <h2 :id="titleId" class="ui-dialog-title">{{ title }}</h2>
          <slot />
        </div>
      </div>
      <div v-if="$slots.actions" class="ui-dialog-actions"><slot name="actions" /></div>
    </div>
  </div>
</template>
