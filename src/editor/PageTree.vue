<script setup lang="ts">
import { computed, ref } from 'vue';
import Icon from '@/components/ui/Icon.vue';
import { state, toast } from '@/store/state';
import { pages } from '@/store/project';

const props = defineProps<{ projectId: string; activePageId: string | null; width?: number }>();
const emit = defineEmits<{ select: [id: string]; create: []; rename: [id: string]; delete: [id: string] }>();

const keyword = ref('');
const menuFor = ref<string | null>(null);

const projectPages = computed(() => state.pages.filter((page) => page.projectId === props.projectId).sort((a,b) => a.sortOrder - b.sortOrder));
const list = computed(() => projectPages.value.filter((page) => page.name.toLocaleLowerCase().includes(keyword.value.trim().toLocaleLowerCase())));
const draggingId = ref('');
const dropTarget = ref('');
const collapsed = ref<string[]>([]);
const groups = computed(() => {
  const groups = new Map<string, typeof list.value>();
  for (const page of list.value) {
    const parts = page.path.replace(/^\/+/, '').split('/');
    const name = parts.length > 1 ? parts.slice(0,-1).join('/') : '项目页面';
    groups.set(name, [...(groups.get(name) ?? []), page]);
  }
  return [...groups].map(([name,pages]) => ({name,pages}));
});
async function drop(target: string) {
  const moving = draggingId.value; draggingId.value = ''; dropTarget.value = '';
  if (!moving) return;
  try { await pages.moveBefore(moving, target); } catch { toast('error','排序未保存，请重试'); }
}
const firstId = computed(() => projectPages.value[0]?.id);
const lastId = computed(() => projectPages.value[projectPages.value.length - 1]?.id);

async function move(id: string, dir: -1 | 1) {
  await pages.reorder(id, dir);
}

function dirty(pageId: string): boolean {
  return pages.hasDraft(pageId);
}
</script>

<template>
  <aside class="tree" aria-label="原型页面" :style="{ width: (width ?? 208) + 'px' }" @keydown.esc="menuFor && ($event.stopPropagation(), menuFor = null)">
    <header class="tree__head">
      <span class="ps-panel-title">页面</span>
      <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" title="新建页面" @click="emit('create')">
        <Icon name="plus" :size="14" />
      </button>
    </header>

    <div class="tree__search">
      <Icon name="search" :size="13" class="ps-dim" />
      <input v-model="keyword" placeholder="筛选页面" aria-label="筛选页面" />
    </div>

    <div class="tree__list">
      <section v-for="group in groups" :key="group.name" class="tree__group">
      <button class="tree__folder" :aria-expanded="!collapsed.includes(group.name)" @click="collapsed = collapsed.includes(group.name) ? collapsed.filter(name => name !== group.name) : [...collapsed,group.name]"><Icon name="folder" :size="13" /><span>{{ group.name }}</span><small>{{ group.pages.length }}</small></button>
      <div v-show="keyword || !collapsed.includes(group.name)" v-for="page in group.pages"
        :key="page.id"
        class="tree__item"
        draggable="true"
        @dragstart="draggingId = page.id; $event.dataTransfer?.setData('text/plain', page.id)"
        @dragover.prevent="dropTarget = page.id"
        @drop.prevent.stop="drop(page.id)"
        @dragend="draggingId = ''; dropTarget = ''"
        :class="{ 'tree__item--active': page.id === props.activePageId, 'tree__item--drop': dropTarget === page.id && draggingId !== page.id }"
      >
        <button class="tree__select" :aria-current="page.id === props.activePageId ? 'page' : undefined" @click="emit('select', page.id)">
          <Icon name="file" :size="13" class="tree__icon" />
          <span class="tree__name ps-truncate">{{ page.name }}</span>
          <span v-if="dirty(page.id)" class="tree__dot" title="有未提交的草稿" />
        </button>
        <button class="tree__more" :aria-label="page.name + ' 的页面操作'" :aria-expanded="menuFor === page.id" @click="menuFor = menuFor === page.id ? null : page.id">
          <Icon name="more" :size="13" />
        </button>

        <div v-if="menuFor === page.id" class="tree__menu" @click.stop>
          <button @click="emit('rename', page.id); menuFor = null">重命名</button>
          <button :disabled="page.id === firstId" @click="move(page.id, -1); menuFor = null">上移</button>
          <button :disabled="page.id === lastId" @click="move(page.id, 1); menuFor = null">下移</button>
          <button class="danger" @click="emit('delete', page.id); menuFor = null">删除</button>
        </div>
      </div>

      </section>
      <div v-if="!list.length" class="tree__empty">{{ keyword.trim() ? '没有匹配的页面' : '暂无页面' }}</div>
    </div>

    <footer class="tree__foot">
      <button class="ps-btn ps-btn--sm" style="width: 100%" @click="emit('create')">
        <Icon name="plus" :size="13" />新建页面
      </button>
    </footer>

    <div v-if="menuFor" class="tree__backdrop" @click="menuFor = null" />
  </aside>
</template>

<style scoped>
.tree {
  width: 208px;
  flex: none;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--ps-border);
  background: var(--ps-surface);
  position: relative;
}
.tree__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 8px 8px 14px;
}
.tree__search {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 8px 6px;
  padding: 0 8px;
  height: 28px;
  border: 1px solid var(--ps-border);
  border-radius: var(--ps-radius-sm);
  background: var(--ps-surface-2);
}
.tree__search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  font-size: 12.5px;
}
.tree__search:focus-within { outline: 2px solid var(--ps-brand); outline-offset: 1px; }
.tree__list { flex: 1; overflow-y: auto; padding: 2px 6px; }
.tree__folder { width: 100%; display: flex; align-items: center; gap: 6px; padding: 10px 6px 5px; border: 0; background: transparent; color: var(--ps-text-3); font-size: 11px; text-align: left; }
.tree__folder span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tree__item--drop { box-shadow: inset 0 2px var(--ps-brand); }
.tree__item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 35px;
  padding: 0 5px 0 2px;
  border-radius: var(--ps-radius-sm);
  cursor: pointer;
  font-size: 12.5px;
  color: var(--ps-text-2);
  transition: background 0.1s ease;
}
.tree__select { display: flex; flex: 1; align-items: center; min-width: 0; min-height: 32px; gap: 7px; color: inherit; background: transparent; border: 0; border-radius: 6px; text-align: left; }
.tree__item:hover { background: var(--ps-surface-3); color: var(--ps-text); }
.tree__item--active { background: var(--ps-brand-soft); color: var(--ps-brand); font-weight: 550; }
.tree__icon { flex: none; opacity: 0.7; }
.tree__name { flex: 1; min-width: 0; }
.tree__dot {
  width: 5px;
  height: 5px;
  flex: none;
  border-radius: 50%;
  background: var(--ps-warning);
}
.tree__more {
  border: 0;
  background: transparent;
  color: var(--ps-text-3);
  padding: 2px;
  border-radius: 4px;
}
.tree__more:hover { background: var(--ps-border); }

.tree__menu {
  position: absolute;
  right: 4px;
  top: 26px;
  z-index: 30;
  min-width: 104px;
  padding: 4px;
  background: var(--ps-surface);
  border: 1px solid var(--ps-border);
  border-radius: var(--ps-radius);
  box-shadow: var(--ps-shadow-md);
  display: flex;
  flex-direction: column;
}
.tree__menu button {
  border: 0;
  background: transparent;
  text-align: left;
  padding: 5px 8px;
  border-radius: 5px;
  font-size: 12px;
  color: var(--ps-text);
}
.tree__menu button:hover:not(:disabled) { background: var(--ps-surface-3); }
.tree__menu button:disabled { opacity: 0.4; cursor: not-allowed; }
.tree__menu .danger { color: var(--ps-danger); }
.tree__backdrop { position: fixed; inset: 0; z-index: 29; }

.tree__empty { padding: 20px 8px; text-align: center; font-size: 12px; color: var(--ps-text-3); }
.tree__foot { padding: 8px; border-top: 1px solid var(--ps-border); }
</style>
