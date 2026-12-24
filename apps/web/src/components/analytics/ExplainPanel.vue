<script setup lang="ts">
/** "How is this calculated?" — closed by default, so the numbers stay uncluttered. */
defineProps<{ summary: string }>();
</script>

<template>
  <details class="an-explain">
    <summary>{{ summary }}</summary>
    <div class="an-explain-body"><slot /></div>
  </details>
</template>
