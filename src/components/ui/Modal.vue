<script setup lang="ts">
import { onMounted, onUnmounted, ref, useId } from 'vue';
import Icon from './Icon.vue';

const props = withDefaults(
  defineProps<{
    title: string;
    width?: number;
    subtitle?: string;
  }>(),
  { width: 480 }
);

const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement | null>(null);
const titleId = useId();
const subtitleId = useId();
let previousFocus: HTMLElement | null = null;

onMounted(() => {
  previousFocus = document.activeElement as HTMLElement | null;
  dialog.value?.showModal();
  const firstField = dialog.value?.querySelector<HTMLElement>('.modal__body input:not([type="hidden"]):not(:disabled), .modal__body textarea:not(:disabled), .modal__body select:not(:disabled)');
  firstField?.focus();
});
onUnmounted(() => {
  if (previousFocus?.isConnected) previousFocus.focus();
});
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="modal" :style="{ width: props.width + 'px' }" :aria-labelledby="titleId" :aria-describedby="props.subtitle ? subtitleId : undefined" @cancel.prevent="emit('close')" @click.self="emit('close')">
      <header class="modal__head">
        <div class="ps-col ps-gap-4">
          <h2 :id="titleId" class="modal__title">{{ props.title }}</h2>
          <p v-if="props.subtitle" :id="subtitleId" class="ps-muted" style="font-size: 12.5px">{{ props.subtitle }}</p>
        </div>
        <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" @click="emit('close')" aria-label="关闭">
          <Icon name="x" :size="15" />
        </button>
      </header>
      <div class="modal__body"><slot /></div>
      <footer v-if="$slots.footer" class="modal__foot"><slot name="footer" /></footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.modal::backdrop { background: var(--ps-overlay); }
.modal {
  max-width: calc(100% - 24px);
  max-height: calc(100dvh - 24px);
  padding: 0;
  color: var(--ps-text);
  background: var(--ps-surface);
  border: 1px solid var(--ps-border);
  border-radius: var(--ps-radius-xl);
  box-shadow: var(--ps-shadow-lg);
  animation: modal-in 0.18s cubic-bezier(0.32, 0.72, 0, 1);
}
.modal[open] { display: flex; flex-direction: column; }
@keyframes modal-in {
  from { opacity: 0; transform: translateY(-8px) scale(0.985); }
}
.modal__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 18px 12px;
}
.modal__title { font-size: 18px; }
.modal__body { padding: 6px 18px 18px; display: flex; flex-direction: column; gap: 14px; min-height: 0; overflow: auto; }
.modal__foot {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px 16px;
  border-top: 1px solid var(--ps-border);
}
</style>
