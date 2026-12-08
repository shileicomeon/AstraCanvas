<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Icon from '@/components/ui/Icon.vue';
import type { ElementInfo, SelectOptions } from '@/types';

const props = defineProps<{ element: ElementInfo | null; width?: number }>();
const emit = defineEmits<{
  style: [prop: string, value: string];
  text: [value: string];
  html: [value: string];
  selectOptions: [settings: SelectOptions];
  remove: [];
  duplicate: [];
  reorder: [dir: 'up' | 'down'];
  insert: [html: string];
}>();

const textValue = ref('');
const htmlValue = ref('');
const selectValue = ref<SelectOptions>();

watch(
  () => props.element,
  (el) => {
    textValue.value = el?.text ?? '';
    htmlValue.value = el?.innerHtml ?? '';
    const settings = el?.selectOptions;
    selectValue.value = settings && { ...settings, options: settings.options.map((row) => ({ ...row })) };
  },
  { immediate: true }
);

function addOption() {
  selectValue.value?.options.push({ source: -1, group: -1, groupLabel: '', label: '', value: null, disabled: false, selected: false });
}

function moveOption(index: number, direction: number) {
  const rows = selectValue.value?.options;
  if (!rows || rows[index]?.group !== rows[index + direction]?.group) return;
  [rows[index], rows[index + direction]] = [rows[index + direction], rows[index]];
}

function chooseDefault(index: number, checked: boolean) {
  const settings = selectValue.value;
  if (!settings) return;
  settings.options.forEach((row, i) => {
    if (i === index) row.selected = checked;
    else if (!settings.multiple && checked) row.selected = false;
  });
}

function changeMultiple(multiple: boolean) {
  const settings = selectValue.value;
  if (!settings) return;
  settings.multiple = multiple;
  const first = settings.options.findIndex((row) => row.selected);
  if (!multiple && first >= 0) chooseDefault(first, true);
}
const STYLE_GROUPS: Array<{ label: string; fields: Array<{ prop: string; label: string; type?: 'color' | 'text' }> }> = [
  { label: '排版', fields: [{ prop: 'fontSize', label: '字号' }, { prop: 'fontWeight', label: '字重' }, { prop: 'lineHeight', label: '行高' }, { prop: 'letterSpacing', label: '字距' }, { prop: 'textAlign', label: '对齐' }, { prop: 'color', label: '文字颜色', type: 'color' }] },
  { label: '外观', fields: [{ prop: 'backgroundColor', label: '背景', type: 'color' }, { prop: 'opacity', label: '透明度' }, { prop: 'borderRadius', label: '圆角' }, { prop: 'boxShadow', label: '阴影' }] },
  { label: '间距', fields: [{ prop: 'padding', label: '内边距' }, { prop: 'margin', label: '外边距' }] }
];

const current = computed(() => props.element?.styles ?? {});

const PRESETS = [
  { label: '主按钮', html: '<button class="btn" style="height:36px;padding:0 16px;border:none;border-radius:8px;background:#4F6EF7;color:#fff;font-size:14px;cursor:pointer;">按钮</button>' },
  { label: '卡片', html: '<div class="card" style="background:#fff;border:1px solid #E5E7EB;border-radius:10px;padding:20px;">卡片内容</div>' },
  { label: '输入框', html: '<input placeholder="请输入" style="height:36px;border:1px solid #E5E7EB;border-radius:8px;padding:0 12px;" />' },
  { label: '标题', html: '<h2 style="font-size:18px;font-weight:600;">标题</h2>' },
  { label: '表格', html: '<table style="width:100%;border-collapse:collapse;font-size:14px;"><thead><tr><th style="text-align:left;padding:10px;border-bottom:1px solid #E5E7EB;">列</th></tr></thead><tbody><tr><td style="padding:10px;border-bottom:1px solid #F3F4F6;">值</td></tr></tbody></table>' }
];

function isColorValue(v: string): boolean {
  return /^(#|rgb|hsl)/.test(v || '') && v !== 'transparent';
}
</script>

<template>
  <aside class="insp" :style="{ width: (width ?? 252) + 'px' }">
    <div v-if="!element" class="ps-empty" style="padding: 40px 16px">
      <Icon name="cursor" :size="22" style="opacity: 0.4" />
      <div>点击画布中的元素<br />开始编辑样式</div>
    </div>

    <template v-else>
      <header class="insp__head">
        <div class="ps-col ps-gap-2">
          <div class="ps-row ps-gap-6">
            <span class="insp__tag">&lt;{{ element.tag }}&gt;</span>
            <span class="ps-dim ps-mono" style="font-size: 10.5px">{{ element.id }}</span>
          </div>
          <div class="ps-dim" style="font-size: 11px">
            {{ element.rect.width }} × {{ element.rect.height }}
          </div>
        </div>
        <div class="ps-row ps-gap-4">
          <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" title="上移一层" @click="emit('reorder', 'up')">
            <Icon name="chevronLeft" :size="13" style="transform: rotate(90deg)" />
          </button>
          <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" title="下移一层" @click="emit('reorder', 'down')">
            <Icon name="chevronRight" :size="13" style="transform: rotate(90deg)" />
          </button>
          <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" title="复制元素" @click="emit('duplicate')">
            <Icon name="copy" :size="13" />
          </button>
          <button class="ps-btn ps-btn--ghost ps-btn--icon ps-btn--sm" title="删除元素" @click="emit('remove')">
            <Icon name="trash" :size="13" />
          </button>
        </div>
      </header>

      <div class="insp__body">
        <section v-if="selectValue" class="insp__group">
          <div class="insp__group-label">下拉选项</div>
          <div class="insp__option-flags">
            <label><input type="checkbox" :checked="selectValue.multiple" @change="changeMultiple(($event.target as HTMLInputElement).checked)" /> 多选</label>
            <label><input v-model="selectValue.required" type="checkbox" /> 必填</label>
            <label><input v-model="selectValue.disabled" type="checkbox" /> 禁用</label>
          </div>
          <div v-for="(row, index) in selectValue.options" :key="index" class="insp__option">
            <span v-if="row.groupLabel" class="ps-dim">{{ row.groupLabel }}</span>
            <input v-model="row.label" class="ps-input" :aria-label="`选项 ${index + 1} 文案`" placeholder="选项文案" />
            <input :value="row.value ?? ''" class="ps-input ps-mono" :aria-label="`选项 ${index + 1} 值`" placeholder="值默认使用文案" @input="row.value = ($event.target as HTMLInputElement).value" />
            <div class="insp__option-flags">
              <label><input :checked="row.selected" type="checkbox" @change="chooseDefault(index, ($event.target as HTMLInputElement).checked)" /> 默认</label>
              <label><input v-model="row.disabled" type="checkbox" /> 禁用</label>
              <button class="ps-btn ps-btn--icon ps-btn--sm" :disabled="index === 0 || selectValue.options[index - 1].group !== row.group" aria-label="上移选项" title="上移选项" @click="moveOption(index, -1)"><Icon name="chevronRight" :size="12" style="transform: rotate(-90deg)" /></button>
              <button class="ps-btn ps-btn--icon ps-btn--sm" :disabled="index + 1 === selectValue.options.length || selectValue.options[index + 1].group !== row.group" aria-label="下移选项" title="下移选项" @click="moveOption(index, 1)"><Icon name="chevronRight" :size="12" style="transform: rotate(90deg)" /></button>
              <button class="ps-btn ps-btn--icon ps-btn--sm" aria-label="删除选项" title="删除选项" @click="selectValue.options.splice(index, 1)"><Icon name="trash" :size="12" /></button>
            </div>
          </div>
          <div class="insp__option-flags">
            <button class="ps-btn ps-btn--sm" @click="addOption">添加选项</button>
            <button class="ps-btn ps-btn--primary ps-btn--sm" @click="emit('selectOptions', selectValue)">应用选项</button>
          </div>
        </section>
        <div v-for="group in STYLE_GROUPS" :key="group.label" class="insp__group">
          <div class="insp__group-label">{{ group.label }}</div>
          <div class="insp__fields">
            <label v-for="f in group.fields" :key="f.prop" class="insp__field">
              <span class="insp__field-label">{{ f.label }}</span>
              <div class="insp__field-input">
                <input
                  v-if="f.type === 'color'"
                  type="color"
                  class="insp__color"
                  :value="isColorValue(current[f.prop]) ? toHex(current[f.prop]) : '#4F6EF7'"
                  @input="emit('style', f.prop, ($event.target as HTMLInputElement).value)"
                />
                <input
                  class="insp__text"
                  :value="current[f.prop]"
                  placeholder="—"
                  @change="emit('style', f.prop, ($event.target as HTMLInputElement).value)"
                />
              </div>
            </label>
          </div>
        </div>

        <div v-if="!selectValue" class="insp__group">
          <div class="insp__group-label">文字</div>
          <textarea v-model="textValue" class="ps-textarea" rows="3" />
          <button class="ps-btn ps-btn--primary ps-btn--sm" style="margin-top: 6px" @click="emit('text', textValue)">应用文字</button>
        </div>

        <div class="insp__group">
          <div class="insp__group-label">布局</div>
          <div class="insp__presets">
            <button class="insp__preset" @click="emit('style', 'display', current.display === 'flex' ? 'block' : 'flex')">
              {{ current.display === 'flex' ? '取消 Flex' : '设为 Flex' }}
            </button>
            <button class="insp__preset" @click="emit('style', 'width', '100%')">宽度 100%</button>
            <button class="insp__preset" @click="emit('style', 'margin', '0 auto')">水平居中</button>
            <button class="insp__preset" @click="emit('style', 'position', 'relative')">相对定位</button>
          </div>
        </div>

        <div class="insp__group">
          <div class="insp__group-label">插入组件</div>
          <div class="insp__presets">
            <button v-for="p in PRESETS" :key="p.label" class="insp__preset" @click="emit('insert', p.html)">
              {{ p.label }}
            </button>
          </div>
        </div>

        <div class="insp__group">
          <div class="insp__group-label">内部 HTML</div>
          <textarea v-model="htmlValue" class="ps-textarea ps-mono" rows="6" spellcheck="false" />
          <button class="ps-btn ps-btn--primary ps-btn--sm" style="margin-top: 6px" @click="emit('html', htmlValue)">替换内容</button>
        </div>
      </div>
    </template>
  </aside>
</template>

<script lang="ts">
function toHex(color: string): string {
  if (!color) return '#4F6EF7';
  if (color.startsWith('#')) {
    if (color.length === 4) {
      return '#' + color[1] + color[1] + color[2] + color[2] + color[3] + color[3];
    }
    return color.slice(0, 7);
  }
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (m) {
    const hex = (n: string) => Number(n).toString(16).padStart(2, '0');
    return '#' + hex(m[1]) + hex(m[2]) + hex(m[3]);
  }
  return '#4F6EF7';
}
</script>

<style scoped>
.insp__option { display: grid; gap: 5px; padding: 8px 0; border-top: 1px solid var(--ps-border); }
.insp__option-flags { display: flex; align-items: center; gap: 5px 8px; flex-wrap: wrap; font-size: 11px; }
.insp__option-flags label { display: inline-flex; align-items: center; gap: 3px; white-space: nowrap; }
.insp {
  width: 252px;
  flex: none;
  display: flex;
  flex-direction: column;
  border-left: 1px solid var(--ps-border);
  background: var(--ps-surface);
  overflow: hidden;
}
.insp__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 10px 8px 12px;
  border-bottom: 1px solid var(--ps-border);
}
.insp__tag {
  font-family: var(--ps-mono);
  font-size: 11.5px;
  color: var(--ps-brand);
  background: var(--ps-brand-soft);
  padding: 1px 5px;
  border-radius: 4px;
}

.insp__body { flex: 1; overflow-y: auto; padding: 10px 12px 20px; }
.insp__group { margin-bottom: 16px; }
.insp__group-label {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--ps-text-3);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  margin-bottom: 7px;
}
.insp__fields { display: flex; flex-direction: column; gap: 5px; }
.insp__field { display: flex; align-items: center; gap: 8px; }
.insp__field-label { width: 56px; flex: none; font-size: 11.5px; color: var(--ps-text-2); }
.insp__field-input { flex: 1; display: flex; align-items: center; gap: 4px; min-width: 0; }
.insp__text {
  width: 100%;
  height: 26px;
  padding: 0 7px;
  border: 1px solid var(--ps-border);
  border-radius: 5px;
  background: var(--ps-surface-2);
  font-size: 11.5px;
  font-family: var(--ps-mono);
  outline: none;
}
.insp__text:focus { border-color: var(--ps-brand); background: var(--ps-surface); }
.insp__color {
  width: 24px;
  height: 26px;
  flex: none;
  padding: 0;
  border: 1px solid var(--ps-border);
  border-radius: 5px;
  background: transparent;
  cursor: pointer;
}
.insp__presets { display: flex; flex-wrap: wrap; gap: 5px; }
.insp__preset {
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--ps-border);
  border-radius: 5px;
  background: var(--ps-surface-2);
  font-size: 11.5px;
  color: var(--ps-text-2);
}
.insp__preset:hover { border-color: var(--ps-brand); color: var(--ps-brand); background: var(--ps-brand-soft); }
</style>
