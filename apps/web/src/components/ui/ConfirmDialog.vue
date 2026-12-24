<script setup lang="ts">
import UiDialog from './UiDialog.vue';
import type { IconName } from './icons';

/**
 * "Are you sure?": a title, a sentence saying what will happen, optionally the
 * record it happens to, and two buttons. A destructive confirmation is red and
 * focuses Cancel; anything else is blue and focuses the action.
 */
withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    message: string;
    /** The record being acted on, as label → value rows. */
    details?: ReadonlyArray<readonly [string, string]>;
    confirmLabel: string;
    tone?: 'danger' | 'info';
    icon?: IconName;
    busy?: boolean;
  }>(),
  { details: () => [], tone: 'danger', icon: 'trash', busy: false },
);
const emit = defineEmits<{ confirm: []; cancel: [] }>();
</script>

<template>
  <UiDialog :open="open" :title="title" :icon="icon" :tone="tone" @close="emit('cancel')">
    <p class="ui-dialog-text">{{ message }}</p>
    <dl v-if="details.length" class="ui-dialog-details">
      <template v-for="[label, value] in details" :key="label">
        <dt>{{ label }}</dt>
        <dd>{{ value }}</dd>
      </template>
    </dl>
    <slot />
    <template #actions>
      <button
        type="button"
        class="ui-btn ui-btn-secondary"
        :data-autofocus="tone === 'danger' ? '' : undefined"
        @click="emit('cancel')"
      >
        Cancel
      </button>
      <button
        type="button"
        class="ui-btn"
        :class="tone === 'danger' ? 'ui-btn-danger' : 'ui-btn-primary'"
        :data-autofocus="tone === 'danger' ? undefined : ''"
        :disabled="busy"
        @click="emit('confirm')"
      >
        {{ confirmLabel }}
      </button>
    </template>
  </UiDialog>
</template>
