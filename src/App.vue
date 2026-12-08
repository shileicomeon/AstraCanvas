<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import AppShell from './components/layout/AppShell.vue';
import Toast from './components/ui/Toast.vue';
import { state } from './store/state';
import { bootstrap } from './store/session';
import Icon from './components/ui/Icon.vue';

const route = useRoute();
const loadError = ref(false);
async function start() {
  loadError.value = false;
  try { await bootstrap(); }
  catch { loadError.value = true; }
}
onMounted(start);

watch(
  () => [state.settings.theme, state.settings.accent] as const,
  ([theme, accent]) => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.accent = accent ?? 'blue';
  },
  { immediate: true }
);
</script>

<template>
  <div v-if="!state.ready && route.name !== 'share'" class="boot">
    <div class="boot__logo"><Icon name="brand" :size="25" /></div>
    <div v-if="loadError" class="boot__text" role="alert">无法打开工作空间</div>
    <button v-if="loadError" class="ps-btn" @click="start">重试</button>
    <div v-else class="boot__text" role="status">正在加载 ProductSpace…</div>
  </div>
  <AppShell v-else>
    <RouterView v-slot="{ Component, route }">
      <component :is="Component" :key="route.params.projectId || route.name" />
    </RouterView>
  </AppShell>
  <Toast />
</template>

<style scoped>
.boot {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
}
.boot__logo {
  width: 40px;
  height: 40px;
  border-radius: 11px;
  background: var(--ps-brand-fill);
  color: var(--ps-on-brand);
  display: grid;
  place-items: center;
  font-weight: 700;
  font-size: 19px;
  box-shadow: var(--ps-shadow-md);
}
.boot__text { font-size: 13px; color: var(--ps-text-2); }
</style>
