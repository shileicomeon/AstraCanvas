import { all, nowISO, put, remove, uid } from '@/db';
import type { AiConversation, AiMessage, AiProvider } from '@/types';
import { state } from './state';

export const providers = {
  async load(): Promise<void> {
    const list = await all<AiProvider>('providers');
    state.providers = list.filter((p) => p.workspaceId === state.activeWorkspaceId);
    if (state.providers.length === 0 && import.meta.env.VITE_AI_API_KEY) {
      await providers.create({
        name: '默认 Provider',
        kind: 'openai',
        baseUrl: import.meta.env.VITE_AI_BASE_URL || 'https://api.openai.com/v1',
        model: import.meta.env.VITE_AI_MODEL || 'gpt-4o-mini',
        apiKey: import.meta.env.VITE_AI_API_KEY,
        isDefault: true
      });
    }
  },

  async create(input: {
    name: string;
    kind: AiProvider['kind'];
    baseUrl: string;
    model: string;
    apiKey: string;
    capabilities?: AiProvider['capabilities'];
    isDefault?: boolean;
  }): Promise<AiProvider> {
    if (input.isDefault) {
      for (const p of state.providers) {
        if (p.isDefault) {
          p.isDefault = false;
          await put('providers', p);
        }
      }
    }
    const provider: AiProvider = {
      id: uid('prv'),
      workspaceId: state.activeWorkspaceId!,
      name: input.name,
      kind: input.kind,
      baseUrl: input.baseUrl.replace(/\/$/, ''),
      model: input.model,
      apiKey: input.apiKey,
      capabilities: input.capabilities,
      isDefault: input.isDefault ?? state.providers.length === 0,
      createdAt: nowISO()
    };
    await put('providers', provider);
    state.providers.push(provider);
    return provider;
  },

  async update(id: string, patch: Partial<AiProvider>): Promise<void> {
    const provider = state.providers.find((p) => p.id === id);
    if (!provider) return;
    if (patch.isDefault) {
      for (const p of state.providers) {
        if (p.id !== id && p.isDefault) {
          p.isDefault = false;
          await put('providers', p);
        }
      }
    }
    Object.assign(provider, patch);
    await put('providers', provider);
  },

  async destroy(id: string): Promise<void> {
    await remove('providers', id);
    state.providers = state.providers.filter((p) => p.id !== id);
  },

  default(): AiProvider | null {
    return state.providers.find((p) => p.isDefault) ?? state.providers[0] ?? null;
  },

  maskKey(key: string): string {
    if (!key) return '';
    if (key.length <= 8) return '********';
    return key.slice(0, 4) + '****' + key.slice(-4);
  }
};

export const conversations = {
  async load(projectId: string): Promise<void> {
    const [convs, msgs] = await Promise.all([all<AiConversation>('conversations'), all<AiMessage>('messages')]);
    state.conversations = convs.filter((c) => c.projectId === projectId);
    const ids = new Set(state.conversations.map((c) => c.id));
    state.messages = msgs.filter((m) => ids.has(m.conversationId)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },

  async create(projectId: string, pageId: string | null, title = '新的对话'): Promise<AiConversation> {
    const conv: AiConversation = {
      id: uid('conv'),
      projectId,
      pageId,
      title,
      createdBy: state.currentUser!.id,
      createdAt: nowISO()
    };
    await put('conversations', conv);
    state.conversations.unshift(conv);
    return conv;
  },

  messages(conversationId: string): AiMessage[] {
    return state.messages.filter((m) => m.conversationId === conversationId);
  },

  async addMessage(input: Omit<AiMessage, 'id' | 'createdAt'>): Promise<AiMessage> {
    const msg: AiMessage = { ...input, id: uid('msg'), createdAt: nowISO() };
    await put('messages', msg);
    state.messages.push(msg);
    return msg;
  }
};
