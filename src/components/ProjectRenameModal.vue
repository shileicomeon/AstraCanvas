<script setup lang="ts">
import { ref, useId } from 'vue';
import Modal from './ui/Modal.vue';
import { projects } from '@/store/project';
import { canWrite } from '@/store/session';
import { toast } from '@/store/state';
import type { Project } from '@/types';

const props = defineProps<{ project: Project }>();
const emit = defineEmits<{ close: [] }>();
const name = ref(props.project.name);
const saving = ref(false);
const error = ref('');
const fieldId = useId();
const errorId = useId();

function close() {
  if (!saving.value) emit('close');
}

async function save() {
  if (saving.value) return;
  if (!canWrite()) {
    error.value = '当前账号没有修改项目的权限';
    return;
  }
  const trimmed = name.value.trim();
  if (!trimmed) {
    error.value = '请填写项目名称';
    return;
  }
  if (trimmed === props.project.name) return close();
  saving.value = true;
  error.value = '';
  try {
    await projects.update(props.project.id, { name: trimmed });
    toast('success', '项目名称已更新');
    emit('close');
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存失败，请重试';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Modal title="重命名项目" @close="close">
    <form class="ps-field" @submit.prevent="save">
      <label class="ps-label" :for="fieldId">项目名称</label>
      <input :id="fieldId" v-model="name" class="ps-input" :disabled="saving"
        :aria-invalid="!!error" :aria-describedby="error ? errorId : undefined"
        placeholder="请输入项目名称" @input="error = ''" />
      <p v-if="error" :id="errorId" class="rename-error" role="alert">{{ error }}</p>
    </form>
    <template #footer>
      <button class="ps-btn" :disabled="saving" @click="close">取消</button>
      <button class="ps-btn ps-btn--primary" :disabled="saving" @click="save">{{ saving ? '保存中…' : '保存名称' }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.rename-error { color: var(--ps-danger); font-size: 12px; }
</style>
