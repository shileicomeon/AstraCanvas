export type HookFormat = 'json' | 'dingtalk' | 'wecom' | 'feishu' | 'slack';

export const HOOK_FORMATS: { value: HookFormat; label: string; hint: string }[] = [
  { value: 'json', label: '原始 JSON', hint: '完整事件对象，给自建服务/CI 用' },
  { value: 'dingtalk', label: '钉钉机器人', hint: 'markdown 消息，含签名关键字' },
  { value: 'wecom', label: '企业微信机器人', hint: 'markdown 消息' },
  { value: 'feishu', label: '飞书机器人', hint: '富文本 post 消息' },
  { value: 'slack', label: 'Slack Incoming Webhook', hint: 'attachment 消息' }
];

function line(event: string, data: Record<string, unknown>): string {
  const name = String(data.name ?? data.pageName ?? '');
  const version = String(data.version ?? data.versionLabel ?? '');
  const project = String(data.projectName ?? data.projectId ?? '');
  const who = String(data.by ?? data.author ?? '');
  const map: Record<string, string> = {
    'release.published': '发布了版本',
    'release.rolledback': '回滚了版本',
    'revision.created': '保存了新版本',
    'annotation.created': '新增了评论',
    'page.updated': '更新了页面'
  };
  const action = map[event] ?? event;
  return [project, action, name, version, who].filter(Boolean).join(' · ');
}

/** 把统一事件转成目标平台要的 JSON 结构 */
export function buildHookBody(
  format: HookFormat,
  event: string,
  data: Record<string, unknown>,
  keyword?: string
): unknown {
  const text = (keyword ? keyword + ' ' : '') + line(event, data);
  if (format === 'dingtalk') {
    return {
      msgtype: 'markdown',
      markdown: {
        title: text.slice(0, 40),
        text: '### ' + text + '\n\n> 事件：`' + event + '`\n> 时间：' + new Date().toLocaleString('zh-CN')
      }
    };
  }
  if (format === 'wecom') {
    return { msgtype: 'markdown', markdown: { content: '**' + text + '**\n事件：' + event + '\n时间：' + new Date().toLocaleString('zh-CN') } };
  }
  if (format === 'feishu') {
    return {
      msg_type: 'post',
      content: { post: { zh_cn: { title: text.slice(0, 40), content: [[{ tag: 'text', text: text + '\n事件：' + event }]] } } }
    };
  }
  if (format === 'slack') {
    return { text, attachments: [{ color: '#4F6EF7', fields: [{ title: '事件', value: event, short: true }] }] };
  }
  return { event, at: new Date().toISOString(), data };
}
