<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import Icon from '@/components/ui/Icon.vue';
import MarkdownPreview from '@/components/ui/MarkdownPreview.vue';
import { pageDocuments } from '@/store/pageDocument';
import { toast } from '@/store/state';
import { businessSignature, documentSections } from '@/lib/documentSections';
import type { DocumentBinding, PageDocument } from '@/types';

const props = defineProps<{ pageId: string; pageName: string; document: PageDocument | null;
  html?: string; activeSection?: string; focusSequence?: number; bindingSection?: string; readOnly?: boolean; locked?: boolean }>();
const emit = defineEmits<{ bind: [sectionId: string]; locate: [binding: DocumentBinding]; sync: []; close: [] }>();
const root = ref<HTMLElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const editing = ref(false);
const saving = ref(false);
const imported = ref(false);
const markdown = ref('');
const fileName = ref('');
const error = ref('');
const sections = computed(() => props.document?.markdown.trim() ? documentSections(props.document.markdown) : []);
const stale = computed(() => !!props.document?.htmlSignature && props.html !== undefined &&
  props.document.htmlSignature !== businessSignature(props.html));
watch(() => [props.activeSection, props.focusSequence, editing.value] as const, async ([id]) => {
  if (!id) return;
  await nextTick();
  root.value?.querySelector('[data-section="' + CSS.escape(id) + '"]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}, { immediate: true, flush: 'post' });
function binding(sectionId: string) { return props.document?.bindings?.find(row => row.sectionId === sectionId); }
function scrollToSection(id: string) {
  root.value?.querySelector('[data-section="' + CSS.escape(id) + '"]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function edit() {
  imported.value = false;
  markdown.value = props.document?.markdown.replace(/<!-- ps-section:[\w-]+ -->\s*/g, '') ?? '# ' + props.pageName + '\n\n## 页面概述\n\n## 关键交互\n';
  fileName.value = props.document?.fileName ?? props.pageName + '.md';
  editing.value = true;
  error.value = '';
}
async function save(bindings = props.document?.bindings) {
  if (props.locked || saving.value) return;
  saving.value = true;
  error.value = '';
  try {
    await pageDocuments.save({ pageId: props.pageId, fileName: fileName.value || props.pageName + '.md', markdown: markdown.value, bindings, resetBindings: imported.value });
    editing.value = false;
    imported.value = false;
  } catch (reason) { error.value = reason instanceof Error ? reason.message : '说明保存失败'; }
  finally { saving.value = false; }
}
async function unbind(sectionId: string) {
  if (!props.document || props.locked) return;
  markdown.value = props.document.markdown;
  fileName.value = props.document.fileName;
  await save(props.document.bindings?.filter(row => row.sectionId !== sectionId));
}
async function importFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || props.locked) return;
  if (!/\.(md|markdown)$/i.test(file.name)) { error.value = '请选择 Markdown 文件'; return; }
  try { markdown.value = await file.text(); fileName.value = file.name; editing.value = true; imported.value = true; error.value = ''; }
  catch { error.value = '无法读取文件，请重试'; }
}
function download() {
  if (!props.document) return;
  const source = props.document.markdown.replace(/<!-- ps-section:[\w-]+ -->\s*/g, '');
  const url = URL.createObjectURL(new Blob([source], { type: 'text/markdown;charset=utf-8' }));
  const link = window.document.createElement('a');
  link.href = url; link.download = props.document.fileName; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('success', '说明已导出');
}
</script>

<template>
  <section ref="root" class="linked-document" aria-label="模块说明">
    <header class="linked-document__header">
      <div class="ps-col ps-gap-4 ps-grow" style="min-width:0"><strong>模块说明</strong><small class="ps-dim ps-truncate">{{ document?.fileName || pageName }}</small></div>
      <button v-if="document" class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" title="导出说明" aria-label="导出说明" @click="download"><Icon name="download" :size="14" /></button>
      <button v-if="!readOnly && document && !editing" class="ps-btn ps-btn--sm" :disabled="locked" @click="edit">编辑</button>
      <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" aria-label="收起模块说明" @click="emit('close')"><Icon name="x" :size="15" /></button>
    </header>
    <input ref="fileInput" hidden type="file" accept=".md,.markdown" @change="importFile" />
    <p v-if="error" class="linked-document__error" role="alert">{{ error }}</p>
    <div v-if="bindingSection" class="linked-document__notice" role="status">点击画布中要关联的模块<button class="ps-btn ps-btn--ghost ps-btn--sm" @click="emit('bind', '')">取消</button></div>
    <div v-if="stale && !readOnly" class="linked-document__notice">页面功能已变化，说明待同步<button class="ps-btn ps-btn--sm" :disabled="locked" @click="emit('sync')">同步说明</button></div>
    <form v-if="editing" class="linked-document__form" @submit.prevent="save()">
      <p v-if="imported" class="ps-dim" style="font-size:12px;margin:0">保存后替换当前说明，再重新关联模块。</p>
      <label class="ps-label">文件名<input v-model="fileName" class="ps-input" :disabled="saving || locked" /></label>
      <label class="ps-label linked-document__field">Markdown<textarea v-model="markdown" class="ps-textarea" spellcheck="false" :disabled="saving || locked" /></label>
      <div class="ps-row ps-gap-6"><button type="button" class="ps-btn ps-btn--ghost ps-btn--sm" @click="fileInput?.click()">导入 .md</button><span class="ps-grow" /><button type="button" class="ps-btn ps-btn--sm" @click="editing = false">取消</button><button class="ps-btn ps-btn--primary ps-btn--sm" :disabled="saving || locked || !markdown.trim()">{{ saving ? '保存中…' : '保存说明' }}</button></div>
    </form>
    <template v-else-if="sections.length">
      <nav class="linked-document__outline" aria-label="说明目录"><a v-for="section in sections" :key="section.id" :href="'#doc-' + section.id" @click.prevent="scrollToSection(section.id)">{{ section.title }}</a></nav>
      <div class="linked-document__content">
        <section v-for="section in sections" :key="section.id" :data-section="section.id" class="linked-document__section" :class="{ 'is-active': activeSection === section.id }" tabindex="0">
          <div class="linked-document__binding">
            <button v-if="binding(section.id)" class="linked-document__location" :title="binding(section.id)?.label" @click="emit('locate', binding(section.id)!)"><Icon name="pin" :size="12" /><span>{{ binding(section.id)?.label || '定位模块' }}</span></button>
            <span v-else class="ps-dim">未关联模块</span>
            <span class="ps-grow" />
            <button v-if="!readOnly" class="ps-btn ps-btn--ghost ps-btn--sm" :disabled="locked || saving" @click="emit('bind', section.id)">{{ binding(section.id) ? '重新关联' : '关联模块' }}</button>
            <button v-if="!readOnly && binding(section.id)" class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" aria-label="解除模块关联" :disabled="locked || saving" @click="unbind(section.id)"><Icon name="x" :size="12" /></button>
          </div>
          <MarkdownPreview :source="section.markdown" />
        </section>
      </div>
    </template>
    <div v-else class="linked-document__empty"><Icon name="file" :size="28" /><strong>把页面和说明放在一起</strong><p>导入 Markdown，再将段落关联到画布模块。点击模块即可定位说明。</p><div v-if="!readOnly" class="ps-row ps-gap-6"><button class="ps-btn" :disabled="locked" @click="fileInput?.click()">导入 .md</button><button class="ps-btn ps-btn--primary" :disabled="locked" @click="edit">编写说明</button></div><button v-if="!readOnly" class="ps-btn ps-btn--ghost ps-btn--sm" :disabled="locked" @click="emit('sync')"><Icon name="sparkles" :size="13" />AI 生成说明</button></div>
  </section>
</template>

<style scoped>
.linked-document { display:flex; flex-direction:column; flex:1; min-height:0; min-width:0; background:var(--ps-surface); }
.linked-document__header { display:flex; align-items:center; gap:6px; padding:14px 16px; border-bottom:1px solid var(--ps-border); }
.linked-document__header strong { font-size:14px; }
.linked-document__header small { font-size:11px; }
.linked-document__outline { display:flex; flex-wrap:wrap; gap:5px 14px; padding:12px 16px; border-bottom:1px solid var(--ps-border); max-height:100px; overflow:auto; }
.linked-document__outline a { font-size:12px; color:var(--ps-text-2); text-decoration:none; }
.linked-document__outline a:hover { color:var(--ps-brand); }
.linked-document__content { overflow:auto; flex:1; min-height:0; padding:10px 12px 28px; }
.linked-document__section { padding:12px 10px 18px; border-bottom:1px solid var(--ps-border); border-left:3px solid transparent; border-radius:4px; scroll-margin:12px; }
.linked-document__section.is-active { border-left-color:var(--ps-brand); background:var(--ps-brand-soft); }
.linked-document__section:focus-visible { outline:2px solid var(--ps-brand); outline-offset:-2px; }
.linked-document__section :deep(.markdown-preview) { font-size:13px; }
.linked-document__section :deep(:is(h1,h2,h3)) { margin-top:8px; border:0; padding:0; font-size:17px; }
.linked-document__binding { display:flex; align-items:center; gap:5px; font-size:11px; min-width:0; }
.linked-document__location { display:flex; align-items:center; gap:4px; min-width:0; max-width:55%; border:0; padding:3px 0; color:var(--ps-brand); background:transparent; font-size:11px; cursor:pointer; }
.linked-document__location span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.linked-document__binding .ps-btn { font-size:11px; }
.linked-document__empty { display:flex; flex:1; flex-direction:column; justify-content:center; align-items:center; gap:12px; padding:28px; text-align:center; }
.linked-document__empty p { font-size:12px; line-height:1.8; color:var(--ps-text-3); margin:0 0 8px; }
.linked-document__form { display:flex; flex:1; flex-direction:column; min-height:0; gap:12px; padding:16px; }
.linked-document__form label { display:flex; flex-direction:column; gap:6px; }
.linked-document__field { flex:1; min-height:100px; }
.linked-document__field textarea { flex:1; resize:none; font:12px/1.7 var(--ps-mono); }
.linked-document__notice { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:9px 14px; background:var(--ps-brand-soft); font-size:12px; }
.linked-document__error { margin:0; padding:10px 16px; font-size:12px; color:var(--ps-danger); }
</style>
