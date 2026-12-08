import { reactive } from 'vue';
import type {
  FeatureSpec,
  AiConversation,
  AiMessage,
  AiProvider,
  Annotation,
  AnnotationComment,
  AppSettings,
  Member,
  KnowledgeDoc,
  Memory,
  Module,
  Page,
  PageDocument,
  PluginRecord,
  Project,
  Release,
  ReleasePage,
  Revision,
  TimelineEvent,
  User,
  WebhookEndpoint,
  Workspace,
  PagePatch
} from '@/types';

export interface AppState {
  ready: boolean;
  loading: boolean;
  currentUser: User | null;
  users: User[];
  workspaces: Workspace[];
  members: Member[];
  activeWorkspaceId: string | null;
  projects: Project[];
  modules: Module[];
  pages: Page[];
  pageDocs: PageDocument[];
  revisions: Revision[];
  releases: Release[];
  releasePages: ReleasePage[];
  annotations: Annotation[];
  comments: AnnotationComment[];
  memories: Memory[];
  knowledge: KnowledgeDoc[];
  specs: FeatureSpec[];
  patches: PagePatch[];
  timeline: TimelineEvent[];
  providers: AiProvider[];
  conversations: AiConversation[];
  messages: AiMessage[];
  plugins: PluginRecord[];
  webhooks: WebhookEndpoint[];
  settings: AppSettings;
  toast: { id: number; type: 'success' | 'error' | 'info'; message: string } | null;
}

export const state = reactive<AppState>({
  ready: false,
  loading: false,
  currentUser: null,
  users: [],
  workspaces: [],
  members: [],
  activeWorkspaceId: null,
  projects: [],
  modules: [],
  pages: [],
  pageDocs: [],
  revisions: [],
  releases: [],
  releasePages: [],
  annotations: [],
  comments: [],
  memories: [],
  knowledge: [],
  specs: [],
  patches: [],
  timeline: [],
  providers: [],
  conversations: [],
  messages: [],
  plugins: [],
  webhooks: [],
  settings: {
    id: 'settings',
    activeWorkspaceId: null,
    activeUserId: null,
    theme: 'light',
    lastProjectId: null,
    editor: { viewport: 'desktop', showAnnotations: true, snapToGrid: true }
  },
  toast: null
});

let toastSeq = 0;
export function toast(type: 'success' | 'error' | 'info', message: string): void {
  const item = { id: ++toastSeq, type, message };
  state.toast = item;
  window.setTimeout(() => {
    if (state.toast?.id === item.id) state.toast = null;
  }, 3200);
}

export function getActiveWorkspace(): Workspace | null {
  return state.workspaces.find((w) => w.id === state.activeWorkspaceId) ?? null;
}

export function getActiveRole(): string | null {
  if (!state.currentUser || !state.activeWorkspaceId) return null;
  const m = state.members.find(
    (x) => x.workspaceId === state.activeWorkspaceId && x.userId === state.currentUser!.id
  );
  return m?.role ?? null;
}
