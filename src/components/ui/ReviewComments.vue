<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import Icon from './Icon.vue';
import { formatDate } from '@/lib/format';
import { loadReviewComments, postReviewComment, randomReviewKey, type ReviewComment } from '@/lib/reviews';

const props = defineProps<{ reviewId: string; pageId: string; pageName: string; version?: string }>();
const comments = ref<ReviewComment[]>([]);
const loading = ref(false);
const sending = ref(false);
const loadError = ref('');
const sendError = ref('');
const content = ref('');
const author = ref('');
try { author.value = localStorage.getItem('productspace.review.author') ?? ''; } catch {}
let request: AbortController | undefined;
let disposed = false;
let pending: Pick<ReviewComment, 'id' | 'author' | 'content'> | undefined;

async function refresh() {
  request?.abort();
  const current = new AbortController();
  request = current;
  loading.value = true;
  loadError.value = '';
  try {
    const result = await loadReviewComments(props.reviewId, props.pageId, current.signal);
    if (current.signal.aborted) return;
    comments.value = result;
  } catch (error) {
    if (!current.signal.aborted) loadError.value = error instanceof Error ? error.message : '评论加载失败';
  } finally {
    if (!current.signal.aborted) loading.value = false;
  }
}

async function send() {
  const text = content.value.trim();
  const name = author.value.trim();
  if (!text || !name || sending.value) return;
  if (!pending || pending.author !== name || pending.content !== text) {
    pending = { id: randomReviewKey(16), author: name, content: text };
  }
  sending.value = true;
  sendError.value = '';
  try {
    const added = await postReviewComment(props.reviewId, props.pageId, pending);
    if (!comments.value.some(comment => comment.id === added.id)) comments.value.push(added);
    content.value = '';
    pending = undefined;
    try { localStorage.setItem('productspace.review.author', name); } catch {}
    if (!disposed) await refresh();
  } catch (error) {
    sendError.value = error instanceof Error ? error.message : '评论发送失败，请重试';
  } finally {
    sending.value = false;
  }
}

watch(() => [props.reviewId, props.pageId], refresh, { immediate: true });
onBeforeUnmount(() => {
  disposed = true;
  request?.abort();
});
</script>

<template>
  <section class="reviews" aria-label="页面评论">
    <header class="reviews__heading">
      <div class="ps-col ps-gap-4">
        <strong>{{ pageName }}</strong>
        <small class="ps-dim">{{ version }} · {{ comments.length }} 条评论</small>
      </div>
      <button class="ps-btn ps-btn--sm" :disabled="loading || sending" @click="refresh">刷新</button>
    </header>
    <div class="reviews__list" aria-live="polite">
      <p v-if="loadError" role="alert" class="reviews__error">{{ loadError }}</p>
      <p v-else-if="loading && !comments.length" class="ps-dim">正在加载评论…</p>
      <div v-else-if="!comments.length" class="reviews__empty">
        <Icon name="message" :size="22" />还没有评论
      </div>
      <article v-for="comment in comments" :key="comment.id" class="reviews__item">
        <header><strong>{{ comment.author }}</strong><time :datetime="comment.createdAt">{{ formatDate(comment.createdAt) }}</time></header>
        <small class="ps-dim">{{ comment.version || version }} · {{ comment.status === 'Resolved' ? '已处理' : '待处理' }}</small>
        <p>{{ comment.content }}</p>
      </article>
    </div>
    <form class="reviews__form" @submit.prevent="send">
      <label class="ps-label">昵称<input v-model="author" class="ps-input" required maxlength="40" autocomplete="nickname" :disabled="sending" /></label>
      <label class="ps-label">评论<textarea v-model="content" class="ps-textarea" required maxlength="2000" rows="3" :disabled="sending" placeholder="给这个页面留下反馈…" /></label>
      <p v-if="sendError" class="reviews__error" role="alert">{{ sendError }}</p>
      <button class="ps-btn ps-btn--primary" type="submit" :disabled="sending || !author.trim() || !content.trim()">{{ sending ? '发送中…' : '发送评论' }}</button>
    </form>
  </section>
</template>

<style scoped>
.reviews { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.reviews__heading, .reviews__form { padding: 14px 16px; }
.reviews__heading { display: flex; justify-content: space-between; align-items: center; gap: 10px; border-bottom: 1px solid var(--ps-border); overflow-wrap: anywhere; }
.reviews__list { flex: 1; overflow: auto; min-height: 48px; padding: 6px 16px; }
.reviews__empty { display: flex; flex-direction: column; gap: 10px; align-items: center; justify-content: center; min-height: 110px; color: var(--ps-text-3); }
.reviews__item { padding: 12px 0; border-bottom: 1px solid var(--ps-border); }
.reviews__item:last-child { border-bottom: 0; }
.reviews__item header { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; overflow-wrap: anywhere; }
.reviews__item time { color: var(--ps-text-3); font-size: 11px; }
.reviews__item p { margin: 7px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.reviews__form { display: grid; gap: 9px; border-top: 1px solid var(--ps-border); background: var(--ps-surface-2); }
.reviews__form label { display: grid; gap: 4px; }
.reviews__form textarea { min-height: 65px; resize: vertical; }
.reviews__form button { justify-self: end; }
.reviews__error { margin: 3px 0; color: var(--ps-danger); font-size: 12px; }
</style>
