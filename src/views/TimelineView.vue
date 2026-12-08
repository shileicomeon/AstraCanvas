<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import Icon from '@/components/ui/Icon.vue';
import { state } from '@/store/state';
import { pages } from '@/store/project';
import { formatDate } from '@/lib/format';

const props = defineProps<{ projectId: string }>();

const filter = ref<'all' | 'user' | 'ai'>('all');

const ICONS: Record<string, string> = {
  'project.created': 'folder',
  'page.created': 'file',
  'page.deleted': 'trash',
  'revision.created': 'git',
  'release.published': 'rocket',
  'release.restored': 'undo',
  'annotation.created': 'message',
  'annotation.resolved': 'check',
  'annotation.reopened': 'refresh',
  'memory.confirmed': 'brain'
};

const events = computed(() =>
  state.timeline.filter((e) => filter.value === 'all' || e.actorType === filter.value)
);

const grouped = computed(() => {
  const map = new Map<string, typeof events.value>();
  for (const e of events.value) {
    const day = e.createdAt.slice(0, 10);
    if (!map.has(day)) map.set(day, []);
    map.get(day)!.push(e);
  }
  return Array.from(map.entries());
});

onMounted(() => pages.load(props.projectId));

function dayLabel(day: string): string {
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  if (day === today) return '今天';
  if (day === yesterday) return '昨天';
  return formatDate(day);
}
</script>

<template>
  <div class="tl ps-view">
    <header class="ps-view-header">
      <div>
        <h1 class="ps-view-title">时间线</h1>
        <p class="ps-view-description">项目全生命周期的事件流</p>
      </div>
      <div class="seg">
        <button class="seg__btn" :class="{ 'seg__btn--active': filter === 'all' }" @click="filter = 'all'">全部</button>
        <button class="seg__btn" :class="{ 'seg__btn--active': filter === 'user' }" @click="filter = 'user'">人工</button>
        <button class="seg__btn" :class="{ 'seg__btn--active': filter === 'ai' }" @click="filter = 'ai'">AI</button>
      </div>
    </header>

    <div v-if="!grouped.length" class="ps-empty">
      <Icon name="clock" :size="26" style="opacity: 0.4" />
      <div>暂无事件</div>
    </div>

    <div v-else class="tl__body">
      <section v-for="[day, list] in grouped" :key="day" class="group">
        <div class="group__label">{{ dayLabel(day) }}</div>
        <ol class="list">
          <li v-for="e in list" :key="e.id" class="item">
            <span class="item__icon" :class="{ 'item__icon--ai': e.actorType === 'ai' }">
              <Icon :name="ICONS[e.type] ?? 'circle'" :size="11" />
            </span>
            <div class="item__body">
              <div class="item__title">{{ e.title }}</div>
              <div class="item__meta">
                {{ e.actorName }} · {{ new Date(e.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) }}
                <span v-if="e.pageId" class="item__page">· {{ state.pages.find((p) => p.id === e.pageId)?.name }}</span>
              </div>
            </div>
          </li>
        </ol>
      </section>
    </div>
  </div>
</template>

<style scoped>
.seg { display: flex; gap: 1px; padding: 2px; border-radius: 7px; background: var(--ps-surface-3); }
.seg__btn { height: 24px; padding: 0 10px; border: 0; border-radius: 5px; background: transparent; font-size: 11.5px; color: var(--ps-text-2); }
.seg__btn--active { background: var(--ps-surface); color: var(--ps-brand); font-weight: 550; box-shadow: var(--ps-shadow-xs); }

.tl__body { display: flex; flex-direction: column; gap: 18px; }
.group__label {
  font-size: 11px;
  font-weight: 600;
  color: var(--ps-text-3);
  letter-spacing: 0.04em;
  margin-bottom: 8px;
}
.list { list-style: none; margin: 0; padding: 0 0 0 9px; border-left: 1px solid var(--ps-border); display: flex; flex-direction: column; gap: 11px; }
.item { display: flex; gap: 9px; margin-left: -19px; }
.item__icon {
  width: 19px;
  height: 19px;
  flex: none;
  border-radius: 50%;
  background: var(--ps-surface);
  border: 1px solid var(--ps-border);
  color: var(--ps-text-2);
  display: grid;
  place-items: center;
}
.item__icon--ai { border-color: var(--ps-ai); color: var(--ps-ai); background: var(--ps-ai-soft); }
.item__body { min-width: 0; padding-top: 1px; }
.item__title { font-size: 12.5px; line-height: 1.55; }
.item__meta { font-size: 10.5px; color: var(--ps-text-3); }
.item__page { color: var(--ps-brand); }
</style>
