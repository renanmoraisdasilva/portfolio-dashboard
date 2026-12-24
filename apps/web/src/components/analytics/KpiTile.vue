<script setup lang="ts">
/** One number with a label and a one-line caption. Extra content (a meter, an editor) goes in the `extra` slot. */
defineProps<{ label: string; value: string; tone?: string }>();
</script>

<template>
  <div class="an-card an-kpi">
    <div class="an-eyebrow">{{ label }}</div>
    <div class="an-kpi-value" :class="tone">
      <slot name="value">{{ value }}</slot>
    </div>
    <div class="an-kpi-caption"><slot /></div>
    <slot name="extra" />
  </div>
</template>
