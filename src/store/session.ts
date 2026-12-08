import { all, get, nowISO, put, remove, uid } from '@/db';
import type { AppSettings, Member, User, Workspace } from '@/types';
import { slugify } from '@/lib/format';
import { getActiveRole, state } from './state';

const SETTINGS_ID = 'settings';

export async function loadSettings(): Promise<AppSettings> {
  const saved = await get<AppSettings>('settings', SETTINGS_ID);
  if (saved) state.settings = { ...state.settings, ...saved };
  return state.settings;
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<void> {
  state.settings = { ...state.settings, ...patch, id: SETTINGS_ID };
  await put('settings', state.settings);
}

export async function bootstrap(): Promise<void> {
  state.loading = true;
  try {
    await loadSettings();

    state.users = await all<User>('users');
    state.workspaces = await all<Workspace>('workspaces');
    state.members = await all<Member>('members');

    if (state.users.length === 0) {
      // 数据库为空 → 只建最简本地身份，不写任何演示业务数据
      await ensureIdentity();
    }

    const settings = state.settings;
    const user = state.users.find((u) => u.id === settings.activeUserId) ?? state.users[0];
    state.currentUser = user ?? null;

    const workspace =
      state.workspaces.find((w) => w.id === settings.activeWorkspaceId) ?? state.workspaces[0];
    state.activeWorkspaceId = workspace?.id ?? null;

    if (!state.currentUser || !state.activeWorkspaceId) {
      // 有账号但没有任何工作空间：补建当前用户为 Owner 的空工作空间，保证界面可用
      await ensureWorkspace();
    }

    await refreshWorkspaceScoped();
    state.ready = true;
  } finally {
    state.loading = false;
  }
}

export async function refreshWorkspaceScoped(): Promise<void> {
  const [{ projects }, { providers }, { plugins, webhooks }, { knowledge }, { specs }, { patches }] = await Promise.all([
    import('./project'),
    import('./provider'),
    import('./plugin'),
    import('./knowledge'),
    import('./spec'),
    import('./patch')
  ]);
  await projects.load();
  await providers.load();
  await plugins.load();
  await webhooks.load();
  await knowledge.load();
  await specs.load();
  await patches.load();
}

export async function switchWorkspace(workspaceId: string): Promise<void> {
  state.activeWorkspaceId = workspaceId;
  await saveSettings({ activeWorkspaceId: workspaceId });
  await refreshWorkspaceScoped();
}

export async function createWorkspace(name: string): Promise<Workspace> {
  if (!state.currentUser) throw new Error('未登录');
  const ws: Workspace = {
    id: uid('ws'),
    name,
    slug: slugify(name) || uid('ws'),
    ownerId: state.currentUser.id,
    createdAt: nowISO()
  };
  await put('workspaces', ws);
  const member: Member = {
    id: uid('mem'),
    workspaceId: ws.id,
    userId: state.currentUser.id,
    role: 'Owner',
    createdAt: nowISO()
  };
  await put('members', member);
  state.workspaces.push(ws);
  state.members.push(member);
  await switchWorkspace(ws.id);
  return ws;
}

export async function updateWorkspace(workspaceId: string, name: string): Promise<void> {
  const ws = state.workspaces.find((w) => w.id === workspaceId);
  if (!ws) return;
  ws.name = name;
  await put('workspaces', ws);
}

export async function inviteMember(workspaceId: string, email: string, name: string, role: Member['role']): Promise<Member> {
  let user = state.users.find((u) => u.email === email);
  if (!user) {
    user = {
      id: uid('user'),
      email,
      name: name || email.split('@')[0],
      avatar: null,
      createdAt: nowISO()
    };
    await put('users', user);
    state.users.push(user);
  }
  const existing = state.members.find((m) => m.workspaceId === workspaceId && m.userId === user!.id);
  if (existing) {
    existing.role = role;
    await put('members', existing);
    return existing;
  }
  const member: Member = {
    id: uid('mem'),
    workspaceId,
    userId: user.id,
    role,
    createdAt: nowISO()
  };
  await put('members', member);
  state.members.push(member);
  return member;
}

export async function updateMemberRole(memberId: string, role: Member['role']): Promise<void> {
  const member = state.members.find((m) => m.id === memberId);
  if (!member) return;
  member.role = role;
  await put('members', member);
}

export async function removeMember(memberId: string): Promise<void> {
  await remove('members', memberId);
  state.members = state.members.filter((m) => m.id !== memberId);
}

export async function switchUser(userId: string): Promise<void> {
  const user = state.users.find((u) => u.id === userId);
  if (!user) return;
  state.currentUser = user;
  await saveSettings({ activeUserId: user.id });
  await refreshWorkspaceScoped();
}

export function canWrite(): boolean {
  const role = getActiveRole();
  return ['Owner', 'Admin', 'ProductManager', 'Developer'].includes(role ?? '');
}

export function canManage(): boolean {
  const role = getActiveRole();
  return ['Owner', 'Admin', 'ProductManager'].includes(role ?? '');
}

export function canAdmin(): boolean {
  const role = getActiveRole();
  return ['Owner', 'Admin'].includes(role ?? '');
}

/** 无工作空间时，为当前用户创建一个空工作空间，避免清空后界面不可用 */
async function ensureWorkspace(): Promise<Workspace> {
  const now = nowISO();
  const owner = state.currentUser;
  const ws: Workspace = {
    id: uid('ws'),
    name: '我的工作空间',
    slug: slugify('我的工作空间') || uid('ws'),
    ownerId: owner?.id ?? '',
    createdAt: now
  };
  await put('workspaces', ws);
  if (owner) {
    const member: Member = {
      id: uid('mem'),
      workspaceId: ws.id,
      userId: owner.id,
      role: 'Owner',
      createdAt: now
    };
    await put('members', member);
    state.members.push(member);
  }
  state.workspaces.push(ws);
  await saveSettings({ activeWorkspaceId: ws.id });
  state.activeWorkspaceId = ws.id;
  return ws;
}

/**
 * 数据库为空时初始化最简本地身份：1 个当前用户 + 1 个空工作空间 + 1 条 Owner 成员。
 * 不写入任何演示项目 / 页面 / 注释 / 记忆，保持清空后的干净状态。
 */
async function ensureIdentity(): Promise<void> {
  const now = nowISO();
  const owner: User = {
    id: uid('user'),
    email: 'local@productspace.dev',
    name: '本地用户',
    avatar: null,
    createdAt: now
  };
  await put('users', owner);
  state.users = [owner];

  const ws: Workspace = {
    id: uid('ws'),
    name: '我的工作空间',
    slug: slugify('我的工作空间') || uid('ws'),
    ownerId: owner.id,
    createdAt: now
  };
  await put('workspaces', ws);
  state.workspaces = [ws];

  const member: Member = {
    id: uid('mem'),
    workspaceId: ws.id,
    userId: owner.id,
    role: 'Owner',
    createdAt: now
  };
  await put('members', member);
  state.members = [member];

  await saveSettings({ activeUserId: owner.id, activeWorkspaceId: ws.id });
}

function memberUser(workspaceId: string, role: Member['role']): Member {
  return {
    id: uid('mem'),
    workspaceId,
    userId: state.users[0].id,
    role,
    createdAt: nowISO()
  };
}

async function seedDemo(): Promise<void> {
  // 不再写入任何演示项目/页面。空库只初始化最简本地身份，
  // 用户从「新建项目 → 导入 HTML」开始自己的闭环。
  await ensureIdentity();
}
