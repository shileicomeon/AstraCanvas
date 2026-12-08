/** ============================================================
 * ProductSpace 数据契约（纯前端版本，直接映射 IndexedDB object store）
 * ============================================================ */

export type Role = 'Owner' | 'Admin' | 'ProductManager' | 'Developer' | 'Reviewer' | 'Viewer';
export type ProjectType = 'Complex' | 'Simple' | 'Template';
export type ProjectStatus = 'Draft' | 'InProgress' | 'Review' | 'Released' | 'Archived';
export type AnnotationType = 'Business' | 'Interaction' | 'Requirement' | 'Development';
export type AnnotationTarget = 'element' | 'point';
export type AnnotationStatus = 'Open' | 'Resolved';
export type MemoryLayer = 'Project' | 'Module' | 'Page' | 'Version' | 'Decision';
export type MemoryStatus = 'Candidate' | 'Confirmed' | 'Superseded' | 'Archived';
export type RevisionSource = 'manual' | 'ai' | 'restore' | 'import';

export interface User {
  id: string;
  email: string;
  name: string;
  avatar: string | null;
  createdAt: string;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  ownerId: string;
  createdAt: string;
}

export interface Member {
  id: string;
  workspaceId: string;
  userId: string;
  role: Role;
  createdAt: string;
}

export interface Project {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  cover: string;
  type: ProjectType;
  status: ProjectStatus;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface Module {
  id: string;
  projectId: string;
  name: string;
  sortOrder: number;
  createdAt: string;
}

export interface Page {
  id: string;
  projectId: string;
  moduleId: string | null;
  name: string;
  path: string;
  draftHtml: string;
  draftUpdatedAt: string | null;
  sortOrder: number;
  currentRevisionId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Markdown 页面说明，和 pageId 对应的 HTML 草稿保持绑定。 */
export interface DocumentBinding {
  sectionId: string;
  elementId: string;
  selector: string;
  label: string;
}

export interface PageDocument {
  id: string;
  projectId: string;
  pageId: string;
  fileName: string;
  markdown: string;
  bindings?: DocumentBinding[];
  htmlSignature?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Revision {
  id: string;
  pageId: string;
  projectId: string;
  version: number;
  versionLabel: string;
  message: string;
  source: RevisionSource;
  authorId: string | null;
  authorName: string;
  html: string;
  documentation?: PageDocument | null;
  createdAt: string;
}

export interface Release {
  id: string;
  projectId: string;
  version: string;
  name: string;
  description: string;
  status: 'Draft' | 'Published';
  createdBy: string;
  createdByName: string;
  createdAt: string;
}

export interface ReleasePage {
  id: string;
  releaseId: string;
  pageId: string;
  revisionId: string;
  pageName: string;
  versionLabel: string;
  html: string;
  documentation?: string;
  documentBindings?: DocumentBinding[];
}

export interface AnnotationComment {
  id: string;
  annotationId: string;
  authorId: string;
  authorName: string;
  content: string;
  createdAt: string;
}

export interface Annotation {
  id: string;
  projectId: string;
  pageId: string;
  type: AnnotationType;
  target: AnnotationTarget;
  elementId: string | null;
  elementSelector: string | null;
  x: number | null;
  y: number | null;
  /** 所属视图作用域（如 data-page="trips"）：不同视图的评论互不串台 */
  scope?: string | null;
  /** 有序的菜单、标签页或弹窗打开控件选择器 */
  viewPath?: string[];
  /** 相对锚点元素的归一化坐标：元素换位置/换视图时评论跟着走 */
  anchorRelX?: number | null;
  anchorRelY?: number | null;
  content: string;
  status: AnnotationStatus;
  authorId: string;
  authorName: string;
  revisionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Memory {
  id: string;
  workspaceId: string;
  projectId: string;
  pageId: string | null;
  layer: MemoryLayer;
  type: string;
  content: string;
  status: MemoryStatus;
  source: string;
  createdBy: string;
  confirmedBy: string | null;
  supersededBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TimelineEvent {
  id: string;
  workspaceId: string;
  projectId: string;
  pageId: string | null;
  type: string;
  title: string;
  payload: Record<string, unknown>;
  actorId: string | null;
  actorName: string;
  actorType: 'user' | 'ai' | 'system';
  createdAt: string;
}

/** 功能说明：挂在具体元素上的「这是什么功能、怎么用」的说明，AI 可读写 */
/**
 * 运行时补丁：页面自带 JS 重建节点（弹窗/列表重渲染）时，把用户改过的样式按指纹重贴回去。
 * 这类节点不在 draftHtml 里，只能靠指纹记住。
 */
export interface PagePatch {
  id: string;
  projectId: string;
  pageId: string;
  /** 元素指纹：tag|class|parentTag|text 前 24 字 */
  sig: string;
  /** 完整 inline style 字符串 */
  style: string;
  createdAt: string;
  updatedAt: string;
}

export interface FeatureSpec {
  id: string;
  projectId: string;
  pageId: string;
  elementId: string;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

export interface AiProvider {
  capabilities?: { tools: boolean; streaming: boolean };
  id: string;
  workspaceId: string;
  name: string;
  kind: 'openai' | 'anthropic' | 'gemini' | 'openai-compatible';
  baseUrl: string;
  model: string;
  apiKey: string;
  isDefault: boolean;
  createdAt: string;
}

export interface AiEditReceipt {
  pageId: string;
  before: string;
  after: string;
  beforeDocument?: PageDocument | null;
  afterDocument?: PageDocument | null;
  changedElements: number;
  verifiedElements: number;
  status: 'verified' | 'unverified' | 'unchanged' | 'failed';
  summary: string;
}

export interface AiMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  toolCalls?: AiToolCall[];
  toolCallId?: string;
  editReceipt?: AiEditReceipt;
  createdAt: string;
}

export interface AiToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: string;
  status: 'pending' | 'success' | 'error';
}

export interface AiConversation {
  id: string;
  projectId: string;
  pageId: string | null;
  title: string;
  createdBy: string;
  createdAt: string;
  /** 滚动摘要：超长对话压缩后存这里，避免把整段历史塞进 prompt */
  summary?: string;
  summarizedAt?: string | null;
}

/** 外部知识库文档：粘贴 / 文件 / URL 导入，供 AI 检索 */
export interface KnowledgeDoc {
  id: string;
  projectId: string | null;
  title: string;
  source: 'paste' | 'file' | 'url';
  url: string | null;
  content: string;
  chars: number;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PluginRecord {
  id: string;
  workspaceId: string;
  pluginId: string;
  name: string;
  version: string;
  description: string;
  manifest: string;
  enabled: boolean;
  config: Record<string, unknown>;
  installedAt: string;
}

export interface WebhookEndpoint {
  /** 目标平台格式，决定发出去的 JSON 结构 */
  format?: 'json' | 'dingtalk' | 'wecom' | 'feishu' | 'slack';
  /** 钉钉安全设置里的自定义关键词，会被拼到消息开头 */
  keyword?: string;
  id: string;
  workspaceId: string;
  url: string;
  events: string[];
  secret: string;
  enabled: boolean;
  createdAt: string;
}

export type WorkspaceAccent = 'blue' | 'cyan' | 'fern' | 'orange' | 'red' | 'plum' | 'ink' | 'rose';

export interface AppSettings {
  id: 'settings';
  activeWorkspaceId: string | null;
  activeUserId: string | null;
  theme: 'light' | 'dark';
  accent?: WorkspaceAccent;
  lastProjectId: string | null;
  editor: {
    viewport: 'desktop' | 'tablet' | 'mobile';
    showAnnotations: boolean;
    snapToGrid: boolean;
  };
}

export interface DiffHunk {
  type: 'equal' | 'add' | 'del';
  line: number;
  content: string;
}

export interface SelectOptions {
  multiple: boolean;
  disabled: boolean;
  required: boolean;
  options: Array<{ source: number; group: number; groupLabel: string; label: string; value: string | null; disabled: boolean; selected: boolean }>;
}

export interface ElementInfo {
  id: string;
  tag: string;
  text: string;
  className: string;
  selector: string;
  rect: { x: number; y: number; width: number; height: number };
  styles: Record<string, string>;
  outerHtml: string;
  innerHtml?: string;
  selectOptions?: SelectOptions;
  parentId: string | null;
  childCount: number;
  inlineTextEditable?: boolean;
  movable: boolean;
  resizable: boolean;
}

export interface AnnotationMarker {
  id: string;
  index: number;
  x: number;
  y: number;
  status: AnnotationStatus;
}

export const ANNOTATION_TYPE_LABEL: Record<AnnotationType, string> = {
  Business: '业务说明',
  Interaction: '交互规则',
  Requirement: '修改需求',
  Development: '开发说明'
};

export const MEMORY_LAYER_LABEL: Record<MemoryLayer, string> = {
  Project: '项目记忆',
  Module: '模块记忆',
  Page: '页面记忆',
  Version: '版本记忆',
  Decision: '决策记忆'
};

export const MEMORY_STATUS_LABEL: Record<MemoryStatus, string> = {
  Candidate: '待确认',
  Confirmed: '已确认',
  Superseded: '已替代',
  Archived: '已归档'
};

export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = {
  Draft: '草稿',
  InProgress: '进行中',
  Review: '评审中',
  Released: '已发布',
  Archived: '已归档'
};

export const ROLE_LABEL: Record<Role, string> = {
  Owner: '所有者',
  Admin: '管理员',
  ProductManager: '产品经理',
  Developer: '开发',
  Reviewer: '评审',
  Viewer: '只读'
};
