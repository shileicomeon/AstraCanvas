<script setup lang="ts">
import { computed } from 'vue';
import { state } from '@/store/state';
import Icon from './Icon.vue';

const toast = computed(() => state.toast);
const icon = computed(() =>
  toast.value?.type === 'success' ? 'check' : toast.value?.type === 'error' ? 'alert' : 'info'
);
</script>

<template>
  <div class="toast-region" role="status" aria-live="polite">
  <Transition name="fade">
    <div v-if="toast" class="toast" :class="'toast--' + toast.type">
      <Icon :name="icon" :size="15" />
      <span>{{ toast.message }}</span>
    </div>
  </Transition>
  </div>
</template>

<style scoped>
.toast {
  position: fixed;
  right: 18px;
  bottom: 28px;
  z-index: 1200;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: min(560px, 90vw);
  padding: 9px 15px;
  border-radius: var(--ps-radius);
  background: var(--ps-text);
  color: var(--ps-surface);
  font-size: 13px;
  font-weight: 500;
  box-shadow: var(--ps-shadow-lg);
}
.toast--success { background: #10804f; color: #fff; }
.toast--error { background: #b83e3e; color: #fff; }
</style>
