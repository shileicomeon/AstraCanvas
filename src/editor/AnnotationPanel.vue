<script setup lang="ts">
import { computed, ref } from 'vue';
import Icon from '@/components/ui/Icon.vue';
import { annotations } from '@/store/annotation';
import { state } from '@/store/state';

const props = defineProps<{ pageId: string | null; projectId?: string; activeId: string | null }>();
const emit = defineEmits<{ focus: [id: string] }>();

const filter = ref<'all' | 'Open' | 'Resolved'>('all');
const pageFilter = ref<'page' | 'project'>('project');
const replyFor = ref<string | null>(null);
const replyText = ref('');

const list = computed(() => {
  const all = pageFilter.value === 'project' && props.projectId
    ? state.annotations.filter((a) => a.projectId === props.projectId).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    : props.pageId ? annotations.forPage(props.pageId) : [];
  return filter.value === 'all' ? all : all.filter((a) => a.status === filter.value);
});

async function resolve(id: string) {
  await annotations.resolve(id);
}

async function reopen(id: string) {
  await annotations.reopen(id);
}

async function destroy(id: string) {
  if (!window.confirm('删除这条评论？')) return;
  await annotations.destroy(id);
}

async function reply(annotationId: string) {
  const text = replyText.value.trim();
  if (!text) return;
  await annotations.addComment(annotationId, text);
  replyText.value = '';
  replyFor.value = null;
}

function comments(id: string) {
  return annotations.commentsFor(id);
}
</script>

<template>
  <section class="ann">
    <header class="ann__head">
      <span class="ps-panel-title">评论 <span class="ps-dim">({{ list.length }})</span></span>
      <div class="ann__filters">
        <button class="ann__filter" :class="{ 'ann__filter--active': pageFilter === 'page' }" @click="pageFilter = 'page'">当前页</button>
        <button class="ann__filter" :class="{ 'ann__filter--active': pageFilter === 'project' }" @click="pageFilter = 'project'">全项目</button>
        <button v-for="f in (['all', 'Open', 'Resolved'] as const)" :key="f" class="ann__filter" :class="{ 'ann__filter--active': filter === f }" @click="filter = f">
          {{ { all: '全部', Open: '待处理', Resolved: '已解决' }[f] }}
        </button>
      </div>
    </header>

    <div v-if="!pageId" class="ps-empty" style="padding: 24px 12px">选择一个页面查看评论</div>

    <template v-else>

      <div class="ann__list">
        <article
          v-for="(a, i) in list"
          :key="a.id"
          class="ann-item"
          :class="{ 'ann-item--active': a.id === activeId, 'ann-item--resolved': a.status === 'Resolved' }"
          @click="emit('focus', a.id)"
        >
          <div class="ann-item__top">
            <span class="ann-item__index">{{ i + 1 }}</span>
            <span class="ps-tag ps-tag--warning">评论</span>
            <span v-if="pageFilter === 'project'" class="ann-item__target ps-truncate">{{ state.pages.find((p) => p.id === a.pageId)?.name ?? '页面已删除' }}</span>
            <span v-if="a.elementId" class="ann-item__target ps-mono ps-truncate">{{ a.elementId }}</span>
            <span v-if="a.scope" class="ps-tag ps-tag--neutral" title="评论只在这个视图里显示">{{ a.scope }}</span>
            <span v-else class="ann-item__target ps-dim">位置批注</span>
          </div>

          <p class="ann-item__content">{{ a.content }}</p>

          <div class="ann-item__meta">
            <span>{{ a.authorName }}</span>
            <span>·</span>
            <span>{{ a.status === 'Open' ? '待处理' : '已解决' }}</span>
            <button class="ann-item__locate" :aria-label="'定位评论：' + a.content" @click.stop="emit('focus', a.id)">
              <Icon name="pin" :size="11" />定位
            </button>
          </div>

          <div v-if="comments(a.id).length" class="ann-item__comments">
            <div v-for="c in comments(a.id)" :key="c.id" class="ann-comment">
              <span class="ann-comment__author">{{ c.authorName }}</span>
              <span>{{ c.content }}</span>
            </div>
          </div>

          <div v-if="replyFor === a.id" class="ann-item__reply" @click.stop>
            <input v-model="replyText" class="ps-input" style="height: 28px; font-size: 12px" placeholder="回复…" @keydown.enter="reply(a.id)" />
            <button class="ps-btn ps-btn--primary ps-btn--sm" @click="reply(a.id)">发送</button>
          </div>

          <div class="ann-item__actions">
            <button class="ps-btn ps-btn--ghost ps-btn--sm" @click.stop="replyFor = replyFor === a.id ? null : a.id">
              <Icon name="message" :size="11" />回复
            </button>
            <button v-if="a.status === 'Open'" class="ps-btn ps-btn--ghost ps-btn--sm" @click.stop="resolve(a.id)">
              <Icon name="check" :size="11" />解决
            </button>
            <button v-else class="ps-btn ps-btn--ghost ps-btn--sm" @click.stop="reopen(a.id)">
              <Icon name="undo" :size="11" />重开
            </button>
            <button class="ps-btn ps-btn--ghost ps-btn--sm" @click.stop="destroy(a.id)">
              <Icon name="trash" :size="11" />
            </button>
          </div>
        </article>

        <div v-if="!list.length" class="ps-empty" style="padding: 28px 12px">
          <Icon name="message" :size="20" style="opacity: 0.35" />
          <div>暂无评论<br />点顶部「评论」，在页面上任意位置写</div>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.ann { display: flex; flex-direction: column; height: 100%; overflow: hidden; }
.ann__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px 8px;
  flex: none;
}
.ann__filters { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 2px; }
.ann__filter {
  height: 22px;
  padding: 0 7px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  font-size: 11px;
  color: var(--ps-text-3);
}
.ann__filter:hover { background: var(--ps-surface-3); }
.ann__filter--active { background: var(--ps-brand-soft); color: var(--ps-brand); font-weight: 550; }

.ann__list { flex: 1; overflow-y: auto; padding: 0 8px 12px; display: flex; flex-direction: column; gap: 6px; }

.ann-item {
  padding: 9px 10px;
  border: 1px solid var(--ps-border);
  border-radius: var(--ps-radius);
  background: var(--ps-surface);
  cursor: pointer;
  transition: border-color 0.12s ease, box-shadow 0.12s ease;
}
.ann-item:hover { border-color: var(--ps-border-strong); box-shadow: var(--ps-shadow-xs); }
.ann-item--active { border-color: var(--ps-brand); box-shadow: var(--ps-ring); }
.ann-item--resolved { opacity: 0.62; }

.ann-item__top { display: flex; align-items: center; gap: 5px; margin-bottom: 5px; }
.ann-item__index {
  width: 15px;
  height: 15px;
  flex: none;
  border-radius: 50% 50% 50% 2px;
  background: var(--ps-warning);
  color: #fff;
  display: grid;
  place-items: center;
  font-size: 9px;
  font-weight: 600;
}
.ann-item--resolved .ann-item__index { background: var(--ps-success); }
.ann-item__target { font-size: 10px; color: var(--ps-text-3); max-width: 90px; }
.ann-item__content { font-size: 12px; line-height: 1.6; color: var(--ps-text); word-break: break-word; }
.ann-item__meta { display: flex; align-items: center; gap: 4px; font-size: 10.5px; color: var(--ps-text-3); margin-top: 4px; }
.ann-item__locate { margin-left: auto; display: inline-flex; align-items: center; gap: 3px; border: 0; border-radius: 4px; padding: 3px 5px; background: var(--ps-brand-soft); color: var(--ps-brand); font-size: 11px; }

.ann-item__comments { margin-top: 7px; padding-top: 6px; border-top: 1px dashed var(--ps-border); display: flex; flex-direction: column; gap: 3px; }
.ann-comment { font-size: 11px; line-height: 1.5; color: var(--ps-text-2); }
.ann-comment__author { color: var(--ps-brand); font-weight: 550; margin-right: 4px; }

.ann-item__reply { display: flex; gap: 4px; margin-top: 7px; }

.ann-item__actions { display: flex; gap: 2px; margin-top: 6px; opacity: 0; transition: opacity 0.12s ease; }
.ann-item:hover .ann-item__actions, .ann-item:focus-within .ann-item__actions { opacity: 1; }
@media (hover: none) { .ann-item__actions { opacity: 1; } }
</style>
