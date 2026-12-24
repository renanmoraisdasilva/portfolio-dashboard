<script setup lang="ts">
import { RouterView } from 'vue-router';
import AppNav from './components/AppNav.vue';
import SettingsModal from './components/dashboard/SettingsModal.vue';
import UiIcon from './components/ui/UiIcon.vue';
import { useDashboardStore } from './stores/dashboard';

const store = useDashboardStore();
</script>

<template>
  <div class="shell">
    <header class="app-header">
      <div class="app-brand">
        <span class="app-logo" aria-hidden="true">₿</span>
        <span class="app-brand-name">Portfolio Dashboard</span>
      </div>

      <div class="app-header-actions">
        <AppNav />
        <button
          type="button"
          class="ui-icon-btn app-settings"
          title="Settings & Tools"
          aria-label="Settings & Tools"
          @click="store.settingsOpen = true"
        >
          <UiIcon name="gear" />
        </button>
      </div>
    </header>

    <RouterView />

    <SettingsModal />
  </div>
</template>
