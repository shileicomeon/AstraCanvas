<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AiEditResult from '@/components/ui/AiEditResult.vue';
import Icon from '@/components/ui/Icon.vue';
import { state, toast } from '@/store/state';
import { providers } from '@/store/provider';
import { memories } from '@/store/memory';
import { chatState, clearChat as clearChatTask, loadHistory, pendingRequirementChats, runningTasks, sendChat, stopChat } from '@/ai/chatTask';
import type { AiEditReceipt, ElementInfo } from '@/types';
import { canConnect } from '@/ai/client';
import { buttonDeletionRequest } from '@/ai/pageEdit';

const props = defineProps<{
  projectId: string;
  pageId: string | null;
  element: ElementInfo | null;
  /** 预览里多选出来的元素 */
  multi?: { psId: string; tag: string; text: string }[];
  onToggleMulti?: (on: boolean) => void;
  onMultiRemove?: (psId: string) => void;
  onMultiClear?: () => void;
  flushDraft: () => Promise<boolean>;
  restoringHistory: boolean;
  width?: number;
}>();
const emit = defineEmits<{ historyCommand: [direction: 'undo' | 'redo']; openPage: [pageId: string]; compare: [receipt: AiEditReceipt] }>();

const scroller = ref<HTMLElement | null>(null);
const showConfig = ref(false);
const multiOn = ref(false);
const now = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | null = null;
const elapsed = computed(() => (running.value ? Math.max(0, Math.round((now.value - chat.value.startedAt) / 1000)) : 0));
const queueCount = computed(() => chat.value.queue.length);

function stop() {
  stopChat(props.projectId, props.pageId);
}

/* 状态放在模块级任务表里：离开页面不中断，回来接着看 */
const chat = computed(() => chatState(props.projectId, props.pageId));
const input = computed({
  get: () => chat.value.composerText,
  set: (text: string) => { chat.value.composerText = text; }
});
const items = computed(() => chat.value.items);
const running = computed(() => chat.value.running);

const provider = computed(() => providers.default());
const hasProvider = computed(() => !!provider.value && canConnect(provider.value, true));
const targetPage = computed(() => state.pages.find((page) => page.id === props.pageId)?.name);
const sending = ref(false);
const projectPages = computed(() => new Map(state.pages.filter(page => page.projectId === props.projectId).map(page => [page.id, page])));
const requirementGroups = computed(() => pendingRequirementChats(props.projectId).map(chat => {
  const { pageId, pageName } = chat.requirements[0];
  const page = projectPages.value.get(pageId);
  return { chat, pageId, page, name: page?.name || pageName };
}));
const requirementCount = computed(() => requirementGroups.value.reduce((count, group) => count + group.chat.requirements.length, 0));
const backgroundTasks = computed(() => runningTasks(props.projectId)
  .filter(task => task.pageId !== props.pageId && task.pageId && projectPages.value.has(task.pageId)));
const canSend = computed(() => !sending.value && !props.restoringHistory && (
  !!input.value.trim() || requirementGroups.value.some(({ page }) => !!page)
));

const QUICK_PROMPTS = [
  '按当前页面的注释，总结还需要修改哪些地方',
  '把这个页面的主按钮改成更大的圆角，并说明改了什么',
  '检查表单校验，补上必填字段的错误提示',
  '为当前页面补一个空状态',
  '把表格列调整为：单号 / 类型 / 供应商 / 操作',
  '为当前页面编写模块说明，并同步关联 Markdown'
];

async function scrollToBottom() {
  await nextTick();
  if (scroller.value) scroller.value.scrollTop = scroller.value.scrollHeight;
}

watch(() => items.value.length, () => void scrollToBottom());

onMounted(async () => {
  ticker = setInterval(() => { now.value = Date.now(); }, 1000);
  await loadHistory(props.projectId, props.pageId);
  await scrollToBottom();
});

watch(
  () => props.pageId,
  async () => {
    multiOn.value = false;
    await loadHistory(props.projectId, props.pageId);
    await scrollToBottom();
  }
);

let mounted = true;
onBeforeUnmount(() => {
  mounted = false;
  if (ticker) clearInterval(ticker);
});

async function send(preset?: string) {
  const text = (preset ?? input.value).trim();
  const draft = chat.value;
  const groups = preset === undefined ? requirementGroups.value.map(group => ({
    ...group, rows: group.chat.requirements.slice()
  })) : [];
  if ((!text && !groups.length) || sending.value || props.restoringHistory) return;
  const directDeletion = !groups.length && props.pageId && !props.multi?.length && buttonDeletionRequest(text, props.element);
  if (!hasProvider.value && !directDeletion) {
    showConfig.value = true;
    toast('error', '请先配置 AI 模型');
    return;
  }
  if (groups.length && provider.value?.capabilities?.tools === false) {
    toast('error', '当前模型仅支持对话，请切换到支持工具调用的模型。');
    return;
  }
  if (!props.projectId) {
    toast('error', '请先打开一个项目');
    return;
  }
  const { projectId, pageId, element, multi } = props;
  const stillHere = () => mounted && projectId === props.projectId && pageId === props.pageId && !props.restoringHistory;
  sending.value = true;
  try {
    if (!await props.flushDraft() || !stillHere()) return;
    let sentText = false;
    for (const group of groups) {
      const page = projectPages.value.get(group.pageId);
      if (!page) {
        group.rows.forEach(row => { row.issue = '原页面已删除'; });
        continue;
      }
      const includeText = page.id === pageId && !!text;
      sendChat({
        projectId, pageId: page.id, pendingRequirements: group.rows, element: null,
        text: includeText ? text : ''
      });
      sentText ||= includeText;
      const submitted = new Set(group.rows.map(row => row.id));
      group.chat.requirements = group.chat.requirements.filter(row => !submitted.has(row.id));
    }
    if (!groups.some(group => group.pageId === pageId) && text) {
      sendChat({ projectId, pageId, element, selection: multi ?? [], text });
      sentText = true;
    }
    if (sentText && preset === undefined && draft.composerText.trim() === text) draft.composerText = '';
    void scrollToBottom();
  } finally {
    sending.value = false;
  }
}

function onInputKey(event: KeyboardEvent) {
  if (event.isComposing || event.altKey) return;
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (mod && !input.value && (key === 'z' || key === 'y')) {
    event.preventDefault();
    emit('historyCommand', key === 'y' || event.shiftKey ? 'redo' : 'undo');
  } else if (!mod && !event.shiftKey && event.key === 'Enter') {
    event.preventDefault();
    void send();
  }
}

function toggleMulti() {
  multiOn.value = !multiOn.value;
  props.onToggleMulti?.(multiOn.value);
  if (multiOn.value) toast('info', '多选模式：在画布上点选元素，选完直接说「一起改」');
}

function batchPrompt() {
  const n = (props.multi ?? []).length;
  send('把选中的 ' + n + ' 个元素统一风格：圆角 10px、主色 #4F6EF7、内边距 12px 16px，改完抽查一个确认生效');
}

function clearChat() {
  void clearChatTask(props.projectId, props.pageId);
}

const nextRules = computed(() => memories.contextRules(props.projectId, props.pageId, input.value));
const candidateCount = computed(() => memories.candidates(props.projectId).length);
</script>

<template>
  <aside class="chat" :style="{ width: (width ?? 336) + 'px' }">
    <header class="chat__head">
      <div class="ps-row ps-gap-6">
        <div class="chat__spark"><Icon name="sparkles" :size="12" /></div>
        <span class="ps-panel-title">AI 产品助手</span>
      </div>
      <div class="ps-row ps-gap-2">
        <RouterLink v-if="candidateCount" :to="{ name: 'memory', params: { projectId } }" class="ps-tag ps-tag--ai" :title="candidateCount + ' 条待确认规则'">待确认 {{ candidateCount }}</RouterLink>
        <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" :class="{ 'ps-btn--primary': multiOn }" title="多选元素，交给 AI 一起处理" @click="toggleMulti">
          <Icon name="grid" :size="13" />
        </button>
        <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" title="清空对话" @click="clearChat">
          <Icon name="refresh" :size="13" />
        </button>
        <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" title="模型设置" @click="showConfig = !showConfig">
          <Icon name="settings" :size="13" />
        </button>
      </div>
    </header>
    <div class="chat__scope ps-truncate" :title="[provider?.model, targetPage].filter(Boolean).join(' · ')">
      {{ provider?.model || '未配置模型' }} · {{ targetPage || '项目' }}<template v-if="provider?.capabilities?.tools === false"> · 仅对话</template>
    </div>
    <details v-if="nextRules.length" class="chat__rules">
      <summary>下次发送将使用 {{ nextRules.length }} 条项目规则</summary>
      <ul><li v-for="rule in nextRules" :key="rule.id">{{ rule.content.slice(0, 1200) }}</li></ul>
      <RouterLink :to="{ name: 'memory', params: { projectId } }">管理项目规则</RouterLink>
    </details>
    <div v-if="backgroundTasks.length" class="chat__background" aria-label="其他页面的 AI 任务">
      <button v-for="task in backgroundTasks" :key="task.key" type="button" class="chat__page-link"
        :title="projectPages.get(task.pageId!)?.name" @click="emit('openPage', task.pageId!)">
        <span class="ps-truncate">{{ projectPages.get(task.pageId!)?.name }}</span>
        <span class="chat__task-status">{{ task.savingDraft ? '保存中' : task.queue.length ? '执行中 · 待执行 ' + task.queue.length : '执行中' }}</span>
        <Icon name="chevronRight" :size="12" />
      </button>
    </div>

    <div v-if="showConfig" class="chat__config">
      <div class="ps-row ps-gap-6" style="justify-content: space-between">
        <span class="ps-label">当前模型</span>
        <RouterLink :to="{ name: 'settings', query: { tab: 'ai' } }" class="ps-btn ps-btn--ghost ps-btn--sm">管理</RouterLink>
      </div>
      <div v-if="provider" class="chat__provider">
        <span class="ps-tag ps-tag--neutral">{{ provider.kind }}</span>
        <span class="ps-mono ps-truncate">{{ provider.model }}</span>
      </div>
      <div v-else class="ps-muted" style="font-size: 12px">尚未配置模型，请前往「设置 → AI 模型」添加。</div>
    </div>

    <div ref="scroller" class="chat__scroll">
      <div v-if="!items.length" class="chat__intro">
        <div class="chat__intro-icon"><Icon name="sparkles" :size="18" /></div>
        <div class="chat__intro-title">{{ hasProvider ? '开始对话' : '尚未配置 AI 模型' }}</div>
        <RouterLink v-if="!hasProvider" :to="{ name: 'settings', query: { tab: 'ai' } }" class="ps-btn ps-btn--sm">
          <Icon name="settings" :size="14" /> 配置模型
        </RouterLink>
        <div v-else class="chat__quick">
          <button v-for="p in QUICK_PROMPTS" :key="p" class="chat__quick-item" @click="send(p)">{{ p }}</button>
        </div>
      </div>

      <template v-for="item in items" :key="item.id">
        <div v-if="item.role === 'user'" class="msg msg--user">
          <div class="msg__bubble">{{ item.content }}</div>
        </div>

        <div v-else-if="item.role === 'assistant'" class="msg msg--ai">
          <div class="msg__avatar"><Icon name="sparkles" :size="11" /></div>
          <div class="msg__bubble msg__bubble--ai">
            <pre class="msg__text">{{ item.content }}</pre>
          </div>
        </div>

        <AiEditResult v-else-if="item.editReceipt" :receipt="item.editReceipt" :project-id="projectId" :locked="running || restoringHistory" @undo="emit('historyCommand', 'undo')" @compare="emit('compare', $event)" />
        <div v-else class="tool">
          <span class="tool__dot" :class="'tool__dot--' + item.tool?.status" />
          <span class="tool__label">{{ item.tool?.label }}</span>
          <span v-if="item.tool?.name === 'queue'" class="tool__queued">{{ item.content }}</span>
          <span v-else-if="item.tool?.status === 'error'" class="tool__err ps-truncate">{{ item.content }}</span>
        </div>
      </template>

      <div v-if="running" class="typing" aria-label="AI 正在执行">
        <div class="typing__dots" aria-hidden="true"><span /><span /><span /></div>
        <span class="typing__elapsed">{{ elapsed }}s</span>
      </div>
    </div>

    <footer class="chat__foot">
      <div v-if="multiOn || (multi ?? []).length" class="chat__multi">
        <div class="ps-row ps-gap-6" style="justify-content: space-between">
          <span class="ps-label">已选 {{ (multi ?? []).length }} 个元素</span>
          <div class="ps-row ps-gap-4">
            <button v-if="(multi ?? []).length" class="ps-btn ps-btn--ghost ps-btn--sm" @click="onMultiClear?.()">清空</button>
            <button class="ps-btn ps-btn--ghost ps-btn--sm" @click="batchPrompt" :disabled="running || (multi ?? []).length < 2">
              <Icon name="sparkles" :size="12" />统一风格（演示）
            </button>
          </div>
        </div>
        <div class="chat__chips">
          <span v-for="m in multi ?? []" :key="m.psId" class="chat__chip" :title="m.psId">
            <span class="chat__chip-idx">{{ m.psId.replace("el_", "") }}</span>
            &lt;{{ m.tag }}&gt; {{ m.text?.slice(0, 10) }}
            <button class="chat__chip-x" title="移出选择" @click="onMultiRemove?.(m.psId)">×</button>
          </span>
          <span v-if="!(multi ?? []).length" class="ps-dim" style="font-size: 11px">点画布上的元素开始选，点第二次取消</span>
        </div>
      </div>
      <div v-if="element && !requirementCount" class="chat__context">
        <Icon name="pin" :size="11" />
        <span class="ps-truncate">已选中 &lt;{{ element.tag }}&gt; {{ element.text?.slice(0, 18) || element.id }}</span>
      </div>
      <div v-if="requirementCount" class="chat__requirements">
        <div class="ps-label">待发送要求 · {{ requirementCount }} 条 · {{ requirementGroups.length }} 页</div>
        <div class="chat__requirement-groups">
          <section v-for="group in requirementGroups" :key="group.chat.key" :aria-label="group.name">
            <div class="chat__requirement-page">
              <button v-if="group.page && group.page.id !== pageId" type="button" class="chat__page-link"
                :title="'打开 ' + group.name" @click="emit('openPage', group.page.id)">
                <span class="ps-truncate">{{ group.name }}</span>
                <Icon name="chevronRight" :size="12" />
              </button>
              <strong v-else class="ps-truncate" :title="group.name">{{ group.name }}</strong>
              <span class="chat__task-status">{{ !group.page ? '已删除' : group.chat.running ? '执行中' : group.page.id === pageId ? '当前页' : '' }}</span>
            </div>
            <ol aria-label="待发送要求">
              <li v-for="requirement in group.chat.requirements" :key="requirement.id">
                <div class="chat__requirement">
                  <strong class="ps-truncate">{{ requirement.target.label || '<' + requirement.target.tag + '>' }}</strong>
                  <span>{{ requirement.text }}</span>
                  <span v-if="requirement.issue" class="chat__requirement-issue" role="status">{{ requirement.issue }}</span>
                </div>
                <button type="button" class="ps-btn ps-btn--ghost ps-btn--sm ps-btn--icon" :disabled="sending" :aria-label="'移除要求：' + requirement.text" title="移除这条要求"
                  @click="group.chat.requirements = group.chat.requirements.filter(row => row.id !== requirement.id)">
                  <Icon name="x" :size="13" />
                </button>
              </li>
            </ol>
          </section>
        </div>
      </div>
      <div class="chat__input-wrap">
        <textarea
          v-model="input"
          class="chat__input"
          rows="3"
          :placeholder="requirementGroups.some(group => group.page?.id !== pageId) ? '补充当前页要求' : '描述你想要的修改，Enter 发送，Shift+Enter 换行'"
          @keydown="onInputKey"
        />
        <button v-if="running && !chat.savingDraft" class="chat__stop-btn" title="停止当前任务" aria-label="停止当前任务" @click="stop()">
          <span class="chat__stop-square" />
        </button>
        <button class="chat__send" :disabled="!canSend" :title="running ? '提交并自动接着执行' : requirementCount ? '发送全部要求' : '发送'" aria-label="发送" @click="send()">
          <Icon name="send" :size="14" />
        </button>
      </div>
      <div class="chat__hint">
        <template v-if="running && queueCount">已提交 {{ queueCount }} 项，完成后自动执行</template>
        <template v-else-if="running">可继续发送，本页任务会自动依次执行</template>
      </div>
    </footer>
  </aside>
</template>

<style scoped>
.chat__scope { padding: 6px 12px; color: var(--ps-text-2); font-size: 11px; border-bottom: 1px solid var(--ps-border); }
.chat__background { display: grid; max-height: 86px; overflow: auto; padding: 4px 12px; border-bottom: 1px solid var(--ps-border); }
.chat__page-link { display: flex; align-items: center; justify-content: flex-start; gap: 5px; min-width: 0; padding: 2px 0; color: var(--ps-text); font: inherit; font-weight: 600; background: none; border: 0; cursor: pointer; }
.chat__page-link:hover .ps-truncate { text-decoration: underline; }
.chat__page-link svg, .chat__task-status { flex: none; }
.chat__task-status { font-size: 11px; color: var(--ps-text-2); font-weight: 400; }
.chat__background .chat__task-status { margin-left: auto; }
.chat__requirements { display: grid; gap: 4px; margin-bottom: 8px; }
.chat__requirement-groups { max-height: 180px; overflow: auto; border: 1px solid var(--ps-border); border-radius: 6px; }
.chat__requirement-groups section + section { border-top: 1px solid var(--ps-border); }
.chat__requirement-page { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; justify-content: space-between; gap: 6px; min-height: 26px; padding: 3px 8px; background: var(--ps-surface); font-size: 12px; }
.chat__requirement-page .chat__task-status:empty { display: none; }
.chat__requirements ol { margin: 0; padding: 0; list-style: none; }
.chat__requirements li { display: flex; align-items: flex-start; gap: 4px; padding: 5px 6px 5px 8px; background: var(--ps-surface-2); }
.chat__requirements li + li { border-top: 1px solid var(--ps-border); }
.chat__requirement { display: grid; gap: 1px; min-width: 0; flex: 1; font-size: 12px; }
.chat__requirement strong { color: var(--ps-text-2); font-size: 11px; }
.chat__requirement span { white-space: pre-wrap; overflow-wrap: anywhere; }
.chat__requirement-issue { color: var(--ps-text-2); font-size: 11px; }
.chat {
  width: 336px;
  flex: none;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--ps-border);
  background: var(--ps-surface);
  box-shadow: 8px 0 32px rgba(16, 24, 40, 0.05);
  overflow: hidden;
}
.chat__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 8px 10px 12px;
  border-bottom: 1px solid var(--ps-border);
  background: linear-gradient(180deg, var(--ps-ai-soft), transparent);
  flex: none;
}
.chat__spark {
  width: 18px;
  height: 18px;
  border-radius: 6px;
  background: var(--ps-brand-fill);
  color: var(--ps-on-brand);
  display: grid;
  place-items: center;
  box-shadow: var(--ps-shadow-xs);
}
.chat__config { padding: 10px 12px; border-bottom: 1px solid var(--ps-border); background: var(--ps-surface-2); display: flex; flex-direction: column; gap: 6px; }
.chat__provider { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--ps-text-2); }

.chat__scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }

.chat__intro { text-align: center; padding: 18px 4px; }
.chat__intro-icon {
  width: 34px;
  height: 34px;
  margin: 0 auto 10px;
  border-radius: 10px;
  background: var(--ps-ai-soft);
  color: var(--ps-ai);
  display: grid;
  place-items: center;
}
.chat__intro-title { font-size: 13px; font-weight: 600; }
.chat__quick { display: flex; flex-direction: column; gap: 5px; margin-top: 14px; }
.chat__quick-item {
  text-align: left;
  padding: 7px 10px;
  border: 1px solid var(--ps-border);
  border-radius: var(--ps-radius);
  background: var(--ps-surface-2);
  font-size: 11.5px;
  color: var(--ps-text-2);
  line-height: 1.45;
  transition: all 0.12s ease;
}
.chat__quick-item:hover { border-color: var(--ps-brand); color: var(--ps-brand); background: var(--ps-brand-soft); }

.msg { display: flex; gap: 7px; }
.msg--user { justify-content: flex-end; }
.msg__bubble {
  max-width: 88%;
  padding: 8px 11px;
  border-radius: 10px 10px 3px 10px;
  background: var(--ps-brand);
  color: var(--ps-on-brand);
  font-size: 12.5px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}
.msg__bubble--ai {
  background: var(--ps-surface-2);
  border: 1px solid var(--ps-border);
  color: var(--ps-text);
  border-radius: 10px 10px 10px 3px;
}
.msg__avatar {
  width: 18px;
  height: 18px;
  flex: none;
  margin-top: 3px;
  border-radius: 6px;
  background: var(--ps-brand-fill);
  color: var(--ps-on-brand);
  display: grid;
  place-items: center;
  box-shadow: var(--ps-shadow-xs);
}
.msg__text {
  margin: 0;
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}

.tool { display: flex; align-items: center; gap: 6px; padding-left: 25px; }
.tool__dot { width: 5px; height: 5px; border-radius: 50%; background: var(--ps-text-3); flex: none; }
.tool__dot--running { background: var(--ps-brand); animation: pulse 1s infinite; }
.tool__dot--success { background: var(--ps-success); }
.tool__dot--error { background: var(--ps-danger); }
@keyframes pulse { 50% { opacity: 0.3; } }
.tool__label { font-size: 11px; color: var(--ps-text-2); font-family: var(--ps-mono); }
.tool__err { font-size: 10.5px; color: var(--ps-danger); }
.tool:has(.tool__queued) { flex-wrap: wrap; }
.tool__queued { flex-basis: 100%; padding-left: 12px; color: var(--ps-text-2); font-size: 11px; white-space: pre-wrap; overflow-wrap: anywhere; }

.typing { display: flex; align-items: center; gap: 8px; padding-left: 25px; min-height: 18px; flex: none; }
.typing__dots { display: flex; align-items: center; gap: 3px; flex: none; }
.typing__dots span {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--ps-text-3);
  animation: bounce 1.1s infinite;
}
.typing__dots span:nth-child(2) { animation-delay: 0.15s; }
.typing__dots span:nth-child(3) { animation-delay: 0.3s; }
.typing__elapsed { min-width: 3ch; font-size: 11px; line-height: 16px; font-variant-numeric: tabular-nums; color: var(--ps-text-3); white-space: nowrap; }
@media (prefers-reduced-motion: reduce) { .typing__dots span { animation: none; } }
@keyframes bounce { 0%, 60%, 100% { transform: translateY(0); opacity: 0.4; } 30% { transform: translateY(-3px); opacity: 1; } }

.chat__foot { flex: none; padding: 8px 10px 10px; border-top: 1px solid var(--ps-border); }
.chat__context {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  margin-bottom: 6px;
  border-radius: 5px;
  background: var(--ps-warning-soft);
  color: var(--ps-warning);
  font-size: 10.5px;
  font-weight: 500;
}
.chat__input-wrap { position: relative; }
.chat__input-wrap:focus-within .chat__input { border-color: var(--ps-brand); box-shadow: var(--ps-ring); }
.chat__input {
  width: 100%;
  padding: 8px 34px 8px 10px;
  border: 1px solid var(--ps-border);
  border-radius: var(--ps-radius);
  background: var(--ps-surface-2);
  font-size: 12.5px;
  line-height: 1.6;
  resize: none;
  outline: none;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.chat__input:focus { border-color: var(--ps-brand); box-shadow: var(--ps-ring); background: var(--ps-surface); }
.chat__send {
  position: absolute;
  right: 6px;
  bottom: 6px;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 6px;
  background: var(--ps-brand);
  color: var(--ps-on-brand);
  display: grid;
  place-items: center;
}
.chat__send:disabled { opacity: 0.35; cursor: not-allowed; }
.chat__send { background: var(--ps-grad-brand); box-shadow: var(--ps-shadow-xs); }
.chat__send:not(:disabled):hover { filter: brightness(1.07); }
.chat__stop-btn { position: absolute; right: 42px; bottom: 6px; width: 26px; height: 26px; display: grid; place-items: center; border: 1px solid var(--ps-border); border-radius: 7px; background: var(--ps-surface); cursor: pointer; }
.chat__stop-btn:hover { border-color: var(--ps-danger, #d9534f); }
.chat__stop-square { width: 9px; height: 9px; border-radius: 2px; background: var(--ps-danger, #d9534f); display: block; }
.chat__hint { font-size: 10px; color: var(--ps-text-3); margin-top: 5px; text-align: center; }
.chat__multi { border-top: 1px solid var(--ps-border); padding: 8px 12px; display: flex; flex-direction: column; gap: 6px; background: var(--ps-surface-2); }
.chat__chips { display: flex; flex-wrap: wrap; gap: 4px; max-height: 60px; overflow: auto; }
.chat__chip { display: inline-flex; align-items: center; gap: 3px; font-size: 11px; padding: 2px 6px; border-radius: 5px; background: var(--ps-surface); border: 1px solid var(--ps-border); color: var(--ps-text-2); }
.chat__chip-x { border: 0; background: transparent; padding: 0 1px; font-size: 11px; line-height: 1; color: var(--ps-text-3); cursor: pointer; }
.chat__chip-x:hover { color: var(--ps-danger, #d9534f); }
.chat__chip-idx { font: 600 9px/1 var(--ps-mono, monospace); color: var(--ps-brand); }
.chat__rules { flex: none; padding: 6px 12px 9px; border-bottom: 1px solid var(--ps-border); color: var(--ps-text-2); font-size: 11px; }
.chat__rules summary { cursor: pointer; color: var(--ps-brand); }
.chat__rules ul { margin: 7px 0; max-height: 140px; overflow: auto; padding-left: 18px; }
.chat__rules li { padding-block: 3px; overflow-wrap: anywhere; }
</style>
