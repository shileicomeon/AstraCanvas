<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import Icon from '../ui/Icon.vue';
import { state, toast } from '@/store/state';
import { createWorkspace, switchWorkspace } from '@/store/session';

defineProps<{ collapsed: boolean }>();
const emit = defineEmits<{ change: [] }>();
const trigger = ref<HTMLButtonElement | null>(null);
const popup = ref<HTMLElement | null>(null);

const open = ref(false);
const creating = ref(false);
const newName = ref('');

const active = computed(() => state.workspaces.find((w) => w.id === state.activeWorkspaceId) ?? null);

function close(restoreFocus = false) {
  open.value = false;
  creating.value = false;
  if (restoreFocus) trigger.value?.focus();
}

async function toggle() {
  if (open.value) return close(true);
  open.value = true;
  await nextTick();
  popup.value?.querySelector<HTMLElement>('button')?.focus();
}

async function startCreating() {
  creating.value = true;
  await nextTick();
  popup.value?.querySelector<HTMLElement>('input')?.focus();
}

async function select(id: string) {
  if (id === state.activeWorkspaceId) return close(true);
  await switchWorkspace(id);
  close(true);
  emit('change');
  toast('success', '已切换工作空间');
}

async function submit() {
  const name = newName.value.trim();
  if (!name) return;
  await createWorkspace(name);
  newName.value = '';
  close(true);
  emit('change');
  toast('success', '工作空间已创建');
}
</script>

<template>
  <div class="ws" :data-collapsed="collapsed" @keydown.esc="open && ($event.stopPropagation(), close(true))">
    <button ref="trigger" class="ws__trigger" type="button" :aria-expanded="open" aria-label="切换工作空间" @click="toggle">
      <div class="ws__badge">{{ (active?.name ?? 'W').slice(0, 1) }}</div>
      <template v-if="!collapsed">
        <div class="ws__meta">
          <span class="ws__name ps-truncate">{{ active?.name ?? '未选择' }}</span>
          <span class="ws__role">{{ state.members.filter((m) => m.workspaceId === active?.id).length }} 位成员</span>
        </div>
        <Icon name="chevronDown" :size="12" class="ps-dim" />
      </template>
    </button>

    <Transition name="fade">
      <div v-if="open" ref="popup" class="ws__pop" @click.stop>
        <div class="ws__pop-title">切换工作空间</div>
        <button
          v-for="w in state.workspaces"
          :key="w.id"
          class="ws__item"
          :class="{ 'ws__item--active': w.id === state.activeWorkspaceId }"
          @click="select(w.id)"
        >
          <div class="ws__badge ws__badge--sm">{{ w.name.slice(0, 1) }}</div>
          <span class="ps-truncate ps-grow" style="text-align: left">{{ w.name }}</span>
          <Icon v-if="w.id === state.activeWorkspaceId" name="check" :size="13" />
        </button>
        <hr class="ps-divider" style="margin: 6px 0" />
        <template v-if="!creating">
          <button class="ws__item" @click="startCreating">
            <Icon name="plus" :size="13" />
            <span>新建工作空间</span>
          </button>
        </template>
        <div v-else class="ws__create">
          <input v-model="newName" class="ps-input" placeholder="工作空间名称" @keydown.enter="submit" />
          <button class="ps-btn ps-btn--primary ps-btn--sm" @click="submit">创建</button>
        </div>
      </div>
    </Transition>
    <div v-if="open" class="ws__backdrop" @click="close()" />
  </div>
</template>

<style scoped>
.ws { position: relative; }
.ws__trigger {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 8px;
  border: 1px solid var(--ps-rail-border);
  border-radius: var(--ps-radius);
  background: var(--ps-rail-hover);
  color: var(--ps-rail-text);
  transition: background 0.12s ease;
}
.ws[data-collapsed="true"] .ws__trigger { justify-content: center; }
.ws__trigger:hover { background: var(--ps-rail-active); }
.ws__trigger :is(.ps-dim, .ws__role) { color: var(--ps-rail-muted); }
.ws__trigger .ws__badge { background: var(--ps-rail-active); color: var(--ps-rail-accent); }
.ws__badge {
  width: 28px;
  height: 28px;
  flex: none;
  border-radius: 6px;
  background: var(--ps-brand-soft);
  color: var(--ps-brand);
  display: grid;
  place-items: center;
  font-size: 11.5px;
  font-weight: 600;
}
.ws__badge--sm { width: 18px; height: 18px; font-size: 10px; border-radius: 5px; }
.ws__meta { text-align: left; display: flex; flex-direction: column; line-height: 1.2; min-width: 0; flex: 1; }
.ws__name { font-size: 12.5px; font-weight: 550; }
.ws__role { font-size: 10.5px; color: var(--ps-text-3); }

.ws__backdrop { position: fixed; inset: 0; z-index: 40; }
.ws__pop {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  right: 0;
  z-index: 41;
  min-width: 208px;
  padding: 6px;
  background: var(--ps-surface);
  border: 1px solid var(--ps-border);
  border-radius: var(--ps-radius-lg);
  box-shadow: var(--ps-shadow-lg);
}
.ws__pop-title {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--ps-text-3);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  padding: 5px 7px;
}
.ws__item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 7px;
  border: 0;
  border-radius: var(--ps-radius-sm);
  background: transparent;
  font-size: 12.5px;
  color: var(--ps-text);
}
.ws__item:hover { background: var(--ps-surface-3); }
.ws__item--active { color: var(--ps-brand); font-weight: 550; }
.ws__create { display: flex; gap: 6px; padding: 4px; }
</style>
